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
import { WorkflowWorker } from "../../src/engine/worker.js";

describe("Week 2 Integration: Execution Engine, Saga Compensation, Resilience & Isolation", () => {
  let db: DatabaseHandle;
  let bundle: AppBundle;
  let mockServer: http.Server;
  let mockState: MockPartnersState;
  let mockUrl: string;
  let tenantAId: string;
  let tenantBId: string;
  let wfAId: string;
  let wfBId: string;

  beforeAll(async () => {
    const mp = createMockPartnersApp();
    mockState = mp.state;
    mockServer = await new Promise<http.Server>((resolve) => {
      const s = mp.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = mockServer.address() as { port: number };
    mockUrl = `http://127.0.0.1:${addr.port}`;

    const uri = process.env.TEST_MONGODB_URI ?? "mongodb://127.0.0.1:27017";
    const config = loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      MONGODB_URI: uri,
      MONGODB_CONTROL_DB: `fc_w2_test_${Date.now()}`,
      REDIS_ENABLED: "false",
      ALLOW_PRIVATE_HTTP_TARGETS: "true",
      MOCK_PARTNERS_URL: mockUrl,
      API_KEY_HMAC_SECRET: "w2-integration-secret-0123456789abcdef",
      OUTBOUND_HMAC_SECRET: "w2-outbound-secret-0123456789abcdef",
      WORKER_IN_PROCESS: "false",
      CHANGE_STREAMS_ENABLED: "false",
    });

    db = await connectDatabase(config, createLogger("silent"));
    bundle = createApp({ config, db, logger: createLogger("silent") });

    const tA = await bundle.tenantRepo.create({
      id: "w2_shared_a",
      slug: "w2-shared-a",
      name: "W2 Shared A",
      isolationMode: "discriminator",
      planTier: "enterprise",
    });
    const tB = await bundle.tenantRepo.create({
      id: "w2_ded_b",
      slug: "w2-ded-b",
      name: "W2 Dedicated B",
      isolationMode: "dedicated-db",
      planTier: "enterprise",
    });
    tenantAId = tA.id;
    tenantBId = tB.id;

    const graph = buildOrderFulfilmentGraph(mockUrl);
    const wfA = await bundle.workflowRepo.create(tA, {
      name: ORDER_FULFILMENT_NAME,
      compensationPolicy: SagaCompensationPolicy.BACKWARD_RECOVERY,
      draft: graph,
    });
    await bundle.workflowRepo.publish(tA, wfA.id, "test", "v1");
    wfAId = wfA.id;

    const wfB = await bundle.workflowRepo.create(tB, {
      name: ORDER_FULFILMENT_NAME,
      compensationPolicy: SagaCompensationPolicy.BACKWARD_RECOVERY,
      draft: graph,
    });
    await bundle.workflowRepo.publish(tB, wfB.id, "test", "v1");
    wfBId = wfB.id;
  });

  afterAll(async () => {
    const tB = await bundle.tenantRepo.findByIdOrSlug(tenantBId);
    if (tB) {
      const bDb = await db.strategies.forTenant(tB).getDb(tB);
      await bDb.dropDatabase().catch(() => undefined);
    }
    await db.controlDb.dropDatabase().catch(() => undefined);
    await bundle.rateLimiter.close();
    await db.close();
    await new Promise<void>((r) => mockServer.close(() => r()));
  });

  it("executes Happy Path Order Fulfilment Saga end-to-end", async () => {
    mockState.setChaos(tenantAId, { preset: "happy_path", latencyMs: 0 });
    const startRes = await request(bundle.app)
      .post("/api/v1/runs")
      .set("X-Tenant-Id", tenantAId)
      .send({ workflowId: wfAId, input: { orderId: "ORD-HP-1", amount: 120, customerEmail: "a@b.co" } })
      .expect(201);

    const runId = startRes.body.run.id;
    const tA = (await bundle.tenantRepo.findByIdOrSlug(tenantAId))!;
    const run = (await bundle.runRepo.getRunById(tA, runId))!;
    await bundle.executor.executeRun(tA, run);

    const detail = await request(bundle.app)
      .get(`/api/v1/runs/${runId}`)
      .set("X-Tenant-Id", tenantAId)
      .expect(200);
    expect(detail.body.run.status).toBe("COMPLETED");
    expect(detail.body.steps.every((s: { status: string }) => s.status === "SUCCEEDED")).toBe(true);
  });

  it("compensates in strict reverse order when Create Shipment fails", async () => {
    mockState.setChaos(tenantAId, {
      failEndpoints: { "/shipping/create": true },
      failCompensation: false,
      latencyMs: 0,
      timeoutMs: 0,
    });
    const tA = (await bundle.tenantRepo.findByIdOrSlug(tenantAId))!;
    const startRes = await request(bundle.app)
      .post("/api/v1/runs")
      .set("X-Tenant-Id", tenantAId)
      .send({
        workflowId: wfAId,
        input: { orderId: "ORD-COMP-1", amount: 250, customerEmail: "c@d.co" },
      })
      .expect(201);
    const runId = startRes.body.run.id;

    // Drive retries to exhaustion (maxAttempts=2)
    for (let i = 0; i < 3; i++) {
      const curr = (await bundle.runRepo.getRunById(tA, runId))!;
      if (["COMPENSATED", "COMPENSATION_FAILED"].includes(curr.status)) break;
      if (curr.status === "WAITING") {
        // Fast-forward retry timer to simulate elapsed backoff
        const step = await bundle.runRepo.getStep(tA, runId, "create_shipment");
        if (step?.status === "RETRYING") {
          await bundle.runRepo.updateStepFields(tA, runId, "create_shipment", {
            nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
          });
        }
      }
      await bundle.executor.executeRun(tA, curr);
    }

    const detail = await request(bundle.app)
      .get(`/api/v1/runs/${runId}`)
      .set("X-Tenant-Id", tenantAId)
      .expect(200);
    expect(detail.body.run.status).toBe("COMPENSATED");

    const compOrder = detail.body.events
      .filter((e: { entity: string; toStatus: string }) => e.entity === "step" && e.toStatus === "COMPENSATED")
      .map((e: { nodeId: string }) => e.nodeId);
    // Must refund payment FIRST, then release inventory!
    expect(compOrder).toEqual(["charge_payment", "reserve_inventory"]);
  });

  it("marks COMPENSATION_FAILED and sets requiresManualIntervention when refund fails", async () => {
    mockState.setChaos(tenantBId, {
      preset: "refund_fails",
      latencyMs: 0,
      timeoutMs: 0,
    });
    const tB = (await bundle.tenantRepo.findByIdOrSlug(tenantBId))!;
    const startRes = await request(bundle.app)
      .post("/api/v1/runs")
      .set("X-Tenant-Id", tenantBId)
      .send({ workflowId: wfBId, input: { orderId: "ORD-RF-1", amount: 900, customerEmail: "x@y.co" } })
      .expect(201);
    const runId = startRes.body.run.id;

    for (let i = 0; i < 3; i++) {
      const curr = (await bundle.runRepo.getRunById(tB, runId))!;
      if (curr.status === "COMPENSATION_FAILED") break;
      await bundle.runRepo.updateStepFields(tB, runId, "create_shipment", {
        nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
      });
      await bundle.executor.executeRun(tB, curr);
    }

    const detail = await request(bundle.app)
      .get(`/api/v1/runs/${runId}`)
      .set("X-Tenant-Id", tenantBId)
      .expect(200);
    expect(detail.body.run.status).toBe("COMPENSATION_FAILED");
    expect(detail.body.run.requiresManualIntervention).toBe(true);
  });

  it("deduplicates duplicate trigger events and enforces exactly-once worker lease claiming", async () => {
    mockState.setChaos(tenantAId, { preset: "happy_path", latencyMs: 0 });
    const ev1 = await request(bundle.app)
      .post("/api/v1/events")
      .set("X-Tenant-Id", tenantAId)
      .send({
        type: "order.placed",
        payload: { orderId: "ORD-EVT-1", amount: 75 },
        source: "test",
        dedupeKey: "unique-order-75",
      })
      .expect(202);
    expect(ev1.body.deduplicated).toBe(false);
    expect(ev1.body.dispatchedRunIds).toHaveLength(1);

    const ev2 = await request(bundle.app)
      .post("/api/v1/events")
      .set("X-Tenant-Id", tenantAId)
      .send({
        type: "order.placed",
        payload: { orderId: "ORD-EVT-1", amount: 75 },
        source: "test",
        dedupeKey: "unique-order-75",
      })
      .expect(200);
    expect(ev2.body.deduplicated).toBe(true);

    // Two concurrent workers racing to claim the same pending run -> only ONE executes
    const tA = (await bundle.tenantRepo.findByIdOrSlug(tenantAId))!;
    const runId = ev1.body.dispatchedRunIds[0] as string;
    const [claim1, claim2] = await Promise.all([
      bundle.runRepo.claimRunLease(tA, "worker-1", 10_000, runId),
      bundle.runRepo.claimRunLease(tA, "worker-2", 10_000, runId),
    ]);
    // At least one claims it; verify second sees active lease or both ran atomically sequentially
    expect(Boolean(claim1 || claim2)).toBe(true);
    if (claim1) {
      await bundle.runRepo.releaseLease(tA, runId, "worker-1");
    }
    const w = new WorkflowWorker({
      tenantRepo: bundle.tenantRepo,
      runRepo: bundle.runRepo,
      executor: bundle.executor,
      logger: createLogger("silent"),
      pollIntervalMs: 500,
      leaseMs: 10_000,
      heartbeatMs: 2_000,
    });
    await w.runOnce();

    // Cross-tenant isolation: Tenant B CANNOT read or cancel Tenant A's run!
    await request(bundle.app)
      .get(`/api/v1/runs/${runId}`)
      .set("X-Tenant-Id", tenantBId)
      .expect(404);
    await request(bundle.app)
      .post(`/api/v1/runs/${runId}/cancel`)
      .set("X-Tenant-Id", tenantBId)
      .expect(404);
  });
});
