import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { SagaCompensationPolicy } from "@flowcraft/shared";
import { loadConfig } from "../../src/config.js";
import { createLogger } from "../../src/logger.js";
import { connectDatabase, type DatabaseHandle } from "../../src/db/connection.js";
import { createApp, type AppBundle } from "../../src/app.js";

describe("Week 3 Day 2 Integration: Sandbox API & WorkflowExecutor Wiring", () => {
  let db: DatabaseHandle;
  let bundle: AppBundle;
  let tenantId: string;
  let readOnlyKey: string;
  let writeKey: string;

  beforeAll(async () => {
    const uri = process.env.TEST_MONGODB_URI ?? "mongodb://127.0.0.1:27017";
    const config = loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      MONGODB_URI: uri,
      MONGODB_CONTROL_DB: `fc_w3_sandbox_${Date.now()}`,
      REDIS_ENABLED: "false",
      WORKER_IN_PROCESS: "false",
      CHANGE_STREAMS_ENABLED: "false",
      SANDBOX_ENABLED: "true",
      SANDBOX_TIMEOUT_MS: "150",
      SANDBOX_MAX_HEAP_MB: "32",
      SANDBOX_MAX_OUTPUT_BYTES: "4096",
      API_KEY_HMAC_SECRET: "w3-sandbox-integration-secret-0123456789abcdef",
    });

    db = await connectDatabase(config, createLogger("silent"));
    bundle = createApp({ config, db, logger: createLogger("silent") });

    const tenant = await bundle.tenantRepo.create({
      id: "w3_sandbox_tnt",
      slug: "w3-sandbox",
      name: "W3 Sandbox Tenant",
      isolationMode: "discriminator",
      planTier: "pro",
    });
    tenantId = tenant.id;

    const rKey = await bundle.apiKeyRepo.create({
      tenantId,
      name: "Read Only",
      scopes: ["workflows:read"],
    });
    readOnlyKey = rKey.plaintextKey;

    const wKey = await bundle.apiKeyRepo.create({
      tenantId,
      name: "Writer",
      scopes: ["workflows:read", "workflows:write"],
    });
    writeKey = wKey.plaintextKey;
  });

  afterAll(async () => {
    await db.controlDb.dropDatabase().catch(() => undefined);
    await bundle.rateLimiter.close();
    await db.close();
  });

  it("reports active sandbox engine & limits via GET /sandbox/info", async () => {
    const res = await request(bundle.app)
      .get("/api/v1/sandbox/info")
      .set("X-API-Key", readOnlyKey)
      .expect(200);

    expect(res.body.engine).toBe("worker-thread-sandbox");
    expect(res.body.limits).toEqual({
      timeoutMs: 150,
      maxHeapMb: 32,
      maxOutputBytes: 4096,
    });
  });

  it("enforces workflows:write scope, runs JS transforms, and maps sandbox errors cleanly", async () => {
    // Read-only key cannot execute arbitrary transforms
    await request(bundle.app)
      .post("/api/v1/sandbox/execute")
      .set("X-API-Key", readOnlyKey)
      .send({ language: "javascript", expression: "return { ok: true };" })
      .expect(403);

    // Valid JS transform succeeds
    const okRes = await request(bundle.app)
      .post("/api/v1/sandbox/execute")
      .set("X-API-Key", writeKey)
      .send({
        language: "javascript",
        expression: "return { orderId: input.orderId, gross: Math.round(input.amount * 1.1) };",
        context: { input: { orderId: "ORD-W3", amount: 100 }, steps: {} },
      })
      .expect(200);
    expect(okRes.body.output).toEqual({ orderId: "ORD-W3", gross: 110 });
    expect(okRes.body.engine).toBe("worker-thread-sandbox");

    // Infinite loop maps to 408 SANDBOX_TIMEOUT
    const timeoutRes = await request(bundle.app)
      .post("/api/v1/sandbox/execute")
      .set("X-API-Key", writeKey)
      .send({ language: "javascript", expression: "while (true) {}" })
      .expect(408);
    expect(timeoutRes.body.error.code).toBe("SANDBOX_TIMEOUT");

    // Forbidden global maps to 422 SANDBOX_INVALID_SCRIPT
    const blockedRes = await request(bundle.app)
      .post("/api/v1/sandbox/execute")
      .set("X-API-Key", writeKey)
      .send({ language: "javascript", expression: "return process.env;" })
      .expect(422);
    expect(blockedRes.body.error.code).toBe("SANDBOX_INVALID_SCRIPT");

    // Oversized output maps to 413 SANDBOX_OUTPUT_TOO_LARGE
    const largeRes = await request(bundle.app)
      .post("/api/v1/sandbox/execute")
      .set("X-API-Key", writeKey)
      .send({ language: "javascript", expression: "return { data: 'z'.repeat(9000) };" })
      .expect(413);
    expect(largeRes.body.error.code).toBe("SANDBOX_OUTPUT_TOO_LARGE");
  });

  it("executes a real workflow containing a JavaScript transform step inside WorkflowExecutor", async () => {
    const tenant = (await bundle.tenantRepo.findByIdOrSlug(tenantId))!;
    const wf = await bundle.workflowRepo.create(tenant, {
      name: "JS Transform Workflow",
      compensationPolicy: SagaCompensationPolicy.NONE,
      draft: {
        nodes: [
          {
            id: "s1",
            type: "start",
            position: { x: 0, y: 0 },
            data: { label: "Start", triggerType: "manual" },
          },
          {
            id: "tx1",
            type: "task",
            position: { x: 200, y: 0 },
            data: {
              label: "Compute Discount",
              taskKind: "transform",
              timeoutMs: 2000,
              retries: 0,
              retryBackoffMs: 0,
              config: {
                language: "javascript",
                expression: "const discount = input.amount * 0.15; return { discount, finalAmount: input.amount - discount };",
              },
            },
          },
          {
            id: "e1",
            type: "end",
            position: { x: 400, y: 0 },
            data: { label: "Done", outcome: "success" },
          },
        ],
        edges: [
          { id: "edge_1", source: "s1", target: "tx1" },
          { id: "edge_2", source: "tx1", target: "e1" },
        ],
      },
    });
    const pub = await bundle.workflowRepo.publish(tenant, wf.id, "test", "v1");

    const { run } = await bundle.runRepo.createRun({
      tenant,
      workflowId: wf.id,
      workflowName: wf.name,
      versionId: pub.version.id,
      versionNumber: pub.version.versionNumber,
      graph: pub.version.executionGraph,
      compensationPolicy: wf.compensationPolicy,
      input: { amount: 200 },
      trigger: { type: "manual" },
    });

    await bundle.executor.executeRun(tenant, run);

    const finished = await bundle.runRepo.getRunById(tenant, run.id);
    const step = await bundle.runRepo.getStep(tenant, run.id, "tx1");
    expect(finished?.status).toBe("COMPLETED");
    expect(step?.status).toBe("SUCCEEDED");
    expect(step?.output).toEqual({ discount: 30, finalAmount: 170 });
  });
});
