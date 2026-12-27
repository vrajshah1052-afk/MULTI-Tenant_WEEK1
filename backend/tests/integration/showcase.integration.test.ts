import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { SagaCompensationPolicy } from "@flowcraft/shared";
import { loadConfig } from "../../src/config.js";
import { createLogger } from "../../src/logger.js";
import { connectDatabase, type DatabaseHandle } from "../../src/db/connection.js";
import { createApp, type AppBundle } from "../../src/app.js";
import { createMockPartnersApp, type MockPartnersState } from "../../src/services/mockPartners.js";
import {
  buildOrderFulfilmentGraph,
  ORDER_FULFILMENT_NAME,
} from "../../src/services/orderSagaTemplate.js";
import {
  DEMO_DEDICATED_SLUG,
  DEMO_SHARED_SLUG,
} from "../../src/routes/showcase.js";

const ADMIN_TOKEN = "showcase-test-admin-token-1234";

describe("Showcase Integration: Isolation Duel, Storage Proof, Attack Probe & Gating", () => {
  let db: DatabaseHandle;
  let bundle: AppBundle;
  let disabledBundle: AppBundle;
  let mockServer: http.Server;
  let mockState: MockPartnersState;
  let mockUrl: string;

  beforeAll(async () => {
    const mp = createMockPartnersApp();
    mockState = mp.state;
    mockServer = await new Promise<http.Server>((resolve) => {
      const s = mp.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = mockServer.address() as { port: number };
    mockUrl = `http://127.0.0.1:${addr.port}`;

    const uri = process.env.TEST_MONGODB_URI ?? "mongodb://127.0.0.1:27017";
    const baseOverrides = {
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      MONGODB_URI: uri,
      MONGODB_CONTROL_DB: `fc_showcase_test_${Date.now()}`,
      REDIS_ENABLED: "false",
      ALLOW_PRIVATE_HTTP_TARGETS: "true",
      MOCK_PARTNERS_URL: mockUrl,
      API_KEY_HMAC_SECRET: "showcase-hmac-secret-0123456789abcdef",
      OUTBOUND_HMAC_SECRET: "showcase-outbound-secret-0123456789abcdef",
      PLATFORM_ADMIN_TOKEN: ADMIN_TOKEN,
    };

    const enabledConfig = loadConfig({ ...baseOverrides, PLATFORM_DEMO_MODE: "true" });
    const disabledConfig = loadConfig({ ...baseOverrides, PLATFORM_DEMO_MODE: "false" });

    db = await connectDatabase(enabledConfig, createLogger("silent"));
    bundle = createApp({ config: enabledConfig, db, logger: createLogger("silent") });
    disabledBundle = createApp({ config: disabledConfig, db, logger: createLogger("silent") });

    const shared = await bundle.tenantRepo.create({
      id: "tnt_acme_shared_sc",
      slug: DEMO_SHARED_SLUG,
      name: "Acme Shared",
      isolationMode: "discriminator",
      planTier: "enterprise",
    });
    const dedicated = await bundle.tenantRepo.create({
      id: "globex_sc",
      slug: DEMO_DEDICATED_SLUG,
      name: "Globex Dedicated",
      isolationMode: "dedicated-db",
      planTier: "enterprise",
    });

    const graph = buildOrderFulfilmentGraph(mockUrl);
    for (const t of [shared, dedicated]) {
      const wf = await bundle.workflowRepo.create(t, {
        name: ORDER_FULFILMENT_NAME,
        compensationPolicy: SagaCompensationPolicy.BACKWARD_RECOVERY,
        draft: graph,
      });
      await bundle.workflowRepo.publish(t, wf.id, "seed", "v1");
    }
  });

  afterAll(async () => {
    const dedicated = await bundle.tenantRepo.findByIdOrSlug(DEMO_DEDICATED_SLUG);
    if (dedicated) {
      const dDb = await db.strategies.forTenant(dedicated).getDb(dedicated);
      await dDb.dropDatabase().catch(() => undefined);
    }
    await db.controlDb.dropDatabase().catch(() => undefined);
    await bundle.rateLimiter.close();
    await disabledBundle.rateLimiter.close();
    await db.close();
    await new Promise<void>((r) => mockServer.close(() => r()));
  });

  it("returns 404 when PLATFORM_DEMO_MODE=false and 403 for non-platform-admin", async () => {
    await request(disabledBundle.app)
      .post("/api/v1/showcase/duels")
      .set("X-Platform-Admin-Token", ADMIN_TOKEN)
      .send({ preset: "happy_path" })
      .expect(404);

    await request(bundle.app)
      .post("/api/v1/showcase/duels")
      .set("X-Platform-Admin-Token", "wrong-token")
      .send({ preset: "happy_path" })
      .expect(403);
  });

  it("proves identical outcomes, physical storage isolation, and 8/8 blocked attacks", async () => {
    const createRes = await request(bundle.app)
      .post("/api/v1/showcase/duels")
      .set("X-Platform-Admin-Token", ADMIN_TOKEN)
      .send({ preset: "happy_path" })
      .expect(201);

    const duelId = createRes.body.duelId as string;
    expect(createRes.body.graphHashes.shared).toBe(createRes.body.graphHashes.dedicated);

    const shared = (await bundle.tenantRepo.findByIdOrSlug(DEMO_SHARED_SLUG))!;
    const dedicated = (await bundle.tenantRepo.findByIdOrSlug(DEMO_DEDICATED_SLUG))!;
    mockState.setChaos(shared.id, { preset: "happy_path", latencyMs: 0 });
    mockState.setChaos(dedicated.id, { preset: "happy_path", latencyMs: 0 });

    const sRun = (await bundle.runRepo.getRunById(shared, createRes.body.runIds.shared))!;
    const dRun = (await bundle.runRepo.getRunById(dedicated, createRes.body.runIds.dedicated))!;
    await Promise.all([
      bundle.executor.executeRun(shared, sRun),
      bundle.executor.executeRun(dedicated, dRun),
    ]);

    const summary = await request(bundle.app)
      .get(`/api/v1/showcase/duels/${duelId}`)
      .set("X-Platform-Admin-Token", ADMIN_TOKEN)
      .expect(200);
    expect(summary.body.verdict.outcomesIdentical).toBe(true);
    expect(summary.body.verdict.compensationOrderIdentical).toBe(true);

    // Storage proof
    const proof = await request(bundle.app)
      .get(`/api/v1/showcase/duels/${duelId}/storage-proof`)
      .set("X-Platform-Admin-Token", ADMIN_TOKEN)
      .expect(200);
    expect(proof.body.physicallyIsolated).toBe(true);
    expect(proof.body.shared.foreignLeakFound).toBe(false);
    expect(proof.body.dedicated.foreignLeakFound).toBe(false);

    // Attack probe (8/8 blocked in both directions)
    const probe = await request(bundle.app)
      .post(`/api/v1/showcase/duels/${duelId}/attack-probe`)
      .set("X-Platform-Admin-Token", ADMIN_TOKEN)
      .expect(200);
    expect(probe.body.blocked).toBe(8);
    expect(probe.body.total).toBe(8);
    expect(probe.body.allBlocked).toBe(true);

    // Benchmarks endpoint
    const bench = await request(bundle.app)
      .post("/api/v1/showcase/benchmarks")
      .set("X-Platform-Admin-Token", ADMIN_TOKEN)
      .send({ iterations: 2, preset: "happy_path" })
      .expect(200);
    expect(bench.body.iterations).toBe(2);
    expect(bench.body.metrics.discriminator).toBeDefined();
    expect(bench.body.metrics.dedicatedDb).toBeDefined();
  });
});
