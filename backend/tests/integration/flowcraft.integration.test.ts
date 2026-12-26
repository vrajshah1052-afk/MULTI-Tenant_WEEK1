import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { setupTestHarness, type TestHarness } from "./harness.js";

describe("Integration: Multi-tenant routing, API keys, rate limiting, workflows & leak isolation", () => {
  let h: TestHarness;

  beforeAll(async () => {
    h = await setupTestHarness();
  });

  afterAll(async () => {
    if (h) await h.cleanup();
  });

  it("provisions discriminator and dedicated-db tenants and routes by header, subdomain, and API key", async () => {
    const tARes = await request(h.bundle.app)
      .post("/api/v1/tenants")
      .send({ slug: "alpha", name: "Alpha Corp", isolationMode: "discriminator", planTier: "free" })
      .expect(201);
    const tenantA = tARes.body.tenant;

    const tBRes = await request(h.bundle.app)
      .post("/api/v1/tenants")
      .send({ slug: "beta-bank", name: "Beta Bank", isolationMode: "dedicated-db", planTier: "pro" })
      .expect(201);
    const tenantB = tBRes.body.tenant;

    const suspRes = await request(h.bundle.app)
      .post("/api/v1/tenants")
      .send({ slug: "frozen", name: "Frozen Inc", isolationMode: "discriminator", planTier: "free" })
      .expect(201);
    await request(h.bundle.app)
      .patch(`/api/v1/tenants/${suspRes.body.tenant.id}`)
      .send({ status: "suspended" })
      .expect(200);

    // Header routing
    const byHeader = await request(h.bundle.app)
      .get("/api/v1/playground/ping")
      .set("X-Tenant-Id", tenantA.id)
      .expect(200);
    expect(byHeader.body.tenantId).toBe(tenantA.id);
    expect(byHeader.body.resolvedVia).toBe("header");

    // Subdomain routing
    const bySub = await request(h.bundle.app)
      .get("/api/v1/playground/ping")
      .set("Host", "beta-bank.flowcraft.local")
      .expect(200);
    expect(bySub.body.tenantId).toBe(tenantB.id);
    expect(bySub.body.resolvedVia).toBe("subdomain");
    expect(bySub.headers["x-tenant-isolation"]).toBe("dedicated-db");

    // Unknown tenant rejected
    await request(h.bundle.app)
      .get("/api/v1/workflows")
      .set("X-Tenant-Id", "nonexistent")
      .expect(404);

    // Suspended tenant rejected
    const suspErr = await request(h.bundle.app)
      .get("/api/v1/workflows")
      .set("X-Tenant-Id", suspRes.body.tenant.id)
      .expect(403);
    expect(suspErr.body.error.code).toBe("TENANT_SUSPENDED");

    // Missing tenant rejected
    await request(h.bundle.app).get("/api/v1/workflows").expect(400);
  });

  it("handles API key create, auth, scope enforcement, rotation grace window, and revoke", async () => {
    const createRes = await request(h.bundle.app)
      .post("/api/v1/api-keys")
      .set("X-Tenant-Id", "alpha")
      .send({ name: "Reader Bot", scopes: ["workflows:read"] })
      .expect(201);

    const plaintext = createRes.body.plaintextKey as string;
    const keyId = createRes.body.key.id as string;
    expect(plaintext).toMatch(/^wf_live_[a-f0-9]{8}_[a-f0-9]{64}$/);

    // Stored listing never exposes plaintext or hash
    const listRes = await request(h.bundle.app)
      .get("/api/v1/api-keys")
      .set("X-Tenant-Id", "alpha")
      .expect(200);
    const stored = listRes.body.keys.find((k: { id: string }) => k.id === keyId);
    expect(stored.plaintextKey).toBeUndefined();
    expect(stored.keyHash).toBeUndefined();

    // Key resolves tenant & allows read
    await request(h.bundle.app)
      .get("/api/v1/workflows")
      .set("Authorization", `Bearer ${plaintext}`)
      .expect(200);

    // Missing write scope rejected with 403
    const scopeErr = await request(h.bundle.app)
      .post("/api/v1/workflows")
      .set("X-API-Key", plaintext)
      .send({ name: "Blocked WF" })
      .expect(403);
    expect(scopeErr.body.error.code).toBe("INSUFFICIENT_SCOPE");

    // Rotate with grace window: both old and new work
    const rotRes = await request(h.bundle.app)
      .post(`/api/v1/api-keys/${keyId}/rotate`)
      .set("X-Tenant-Id", "alpha")
      .send({ graceWindowSeconds: 3600 })
      .expect(200);
    const newPlain = rotRes.body.newKey.plaintextKey as string;

    await request(h.bundle.app)
      .get("/api/v1/workflows")
      .set("X-API-Key", plaintext)
      .expect(200);
    await request(h.bundle.app)
      .get("/api/v1/workflows")
      .set("X-API-Key", newPlain)
      .expect(200);

    // Revoke immediately blocks old key
    await request(h.bundle.app)
      .post(`/api/v1/api-keys/${keyId}/revoke`)
      .set("X-Tenant-Id", "alpha")
      .expect(200);

    await request(h.bundle.app)
      .get("/api/v1/workflows")
      .set("X-API-Key", plaintext)
      .expect(401);
  });

  it("enforces workflow CRUD, server-side 422 on invalid graphs, publish, and version restore", async () => {
    const createRes = await request(h.bundle.app)
      .post("/api/v1/workflows")
      .set("X-Tenant-Id", "alpha")
      .send({ name: "Order Saga" })
      .expect(201);
    const wfId = createRes.body.workflow.id as string;

    // Publish valid starter graph -> v1
    const pub1 = await request(h.bundle.app)
      .post(`/api/v1/workflows/${wfId}/publish`)
      .set("X-Tenant-Id", "alpha")
      .send({ notes: "Initial release" })
      .expect(201);
    expect(pub1.body.version.versionNumber).toBe(1);
    expect(pub1.body.version.hash).toMatch(/^[a-f0-9]{64}$/);

    // Save invalid cyclic graph
    await request(h.bundle.app)
      .patch(`/api/v1/workflows/${wfId}`)
      .set("X-Tenant-Id", "alpha")
      .send({
        draft: {
          nodes: [
            { id: "s", type: "start", position: { x: 0, y: 0 }, data: { label: "S", triggerType: "manual" } },
            { id: "a", type: "task", position: { x: 1, y: 0 }, data: { label: "A", taskKind: "delay", timeoutMs: 1000, retries: 0, retryBackoffMs: 0, config: { durationMs: 500 } } },
            { id: "e", type: "end", position: { x: 2, y: 0 }, data: { label: "E", outcome: "success" } },
          ],
          edges: [
            { id: "e1", source: "s", target: "a" },
            { id: "e2", source: "a", target: "a" },
          ],
        },
      })
      .expect(200);

    // Server rejects invalid publish with 422
    const reject = await request(h.bundle.app)
      .post(`/api/v1/workflows/${wfId}/publish`)
      .set("X-Tenant-Id", "alpha")
      .send({ notes: "Should fail" })
      .expect(422);
    expect(reject.body.error.code).toBe("INVALID_WORKFLOW_GRAPH");

    // Restore v1 back into draft
    const restored = await request(h.bundle.app)
      .post(`/api/v1/workflows/${wfId}/versions/1/restore`)
      .set("X-Tenant-Id", "alpha")
      .expect(200);
    expect(restored.body.workflow.validationValid).toBe(true);

    // Week 2 runs stub endpoint works
    const runsRes = await request(h.bundle.app)
      .get(`/api/v1/workflows/${wfId}/runs`)
      .set("X-Tenant-Id", "alpha")
      .expect(200);
    expect(runsRes.body.runs).toEqual([]);
  });

  it("enforces sliding-window 429 with Retry-After and X-RateLimit headers", async () => {
    const rateTenantRes = await request(h.bundle.app)
      .post("/api/v1/tenants")
      .send({ slug: "rl-free", name: "RateLimit Free", isolationMode: "discriminator", planTier: "free" })
      .expect(201);
    const tid = rateTenantRes.body.tenant.id;

    // Free plan allows 30 requests per window
    for (let i = 0; i < 30; i++) {
      const ok = await request(h.bundle.app)
        .get("/api/v1/playground/ping")
        .set("X-Tenant-Id", tid)
        .expect(200);
      expect(ok.headers["x-ratelimit-limit"]).toBe("30");
      expect(ok.headers["x-ratelimit-store"]).toBe("memory");
    }

    const throttled = await request(h.bundle.app)
      .get("/api/v1/playground/ping")
      .set("X-Tenant-Id", tid)
      .expect(429);
    expect(throttled.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
    expect(Number(throttled.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(throttled.headers["x-ratelimit-remaining"]).toBe("0");
  });

  it("proves ZERO cross-tenant data leakage under BOTH discriminator and dedicated-db modes", async () => {
    const reportRes = await request(h.bundle.app)
      .post("/api/v1/tenants/leak-test")
      .expect(200);

    expect(reportRes.body.overallPassed).toBe(true);
    expect(reportRes.body.assertions.length).toBeGreaterThanOrEqual(12);
    for (const a of reportRes.body.assertions) {
      expect(a.passed).toBe(true);
    }

    // Verify API-level workflow isolation between alpha (discriminator) and beta-bank (dedicated-db)
    const alphaWf = await request(h.bundle.app)
      .post("/api/v1/workflows")
      .set("X-Tenant-Id", "alpha")
      .send({ name: "Alpha Confidential" })
      .expect(201);

    const betaList = await request(h.bundle.app)
      .get("/api/v1/workflows")
      .set("X-Tenant-Id", "beta-bank")
      .expect(200);
    expect(
      betaList.body.workflows.some((w: { id: string }) => w.id === alphaWf.body.workflow.id)
    ).toBe(false);

    await request(h.bundle.app)
      .get(`/api/v1/workflows/${alphaWf.body.workflow.id}`)
      .set("X-Tenant-Id", "beta-bank")
      .expect(404);
  });
});
