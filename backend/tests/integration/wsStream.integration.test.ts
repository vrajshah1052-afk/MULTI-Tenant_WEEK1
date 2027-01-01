import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SagaCompensationPolicy } from "@flowcraft/shared";
import { loadConfig } from "../../src/config.js";
import { createLogger } from "../../src/logger.js";
import { connectDatabase, type DatabaseHandle } from "../../src/db/connection.js";
import { createApp, type AppBundle } from "../../src/app.js";
import { RunWebSocketServer, type WsServerMessage } from "../../src/engine/wsStreamServer.js";

function openWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

function nextMessage(ws: WebSocket, timeoutMs = 4000): Promise<WsServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS frame")), timeoutMs);
    ws.once("message", (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(raw.toString("utf8")) as WsServerMessage);
    });
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 4000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS close")), timeoutMs);
    ws.once("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString("utf8") });
    });
  });
}

describe("Week 3 Day 3 Integration: Bidirectional WebSocket Tracing Gateway", () => {
  let db: DatabaseHandle;
  let bundle: AppBundle;
  let server: http.Server;
  let wsServer: RunWebSocketServer;
  let wsUrl: string;
  let tenantAId: string;
  let tenantBId: string;
  let runAId: string;
  let readKeyA: string;
  let noReadScopeKeyA: string;

  beforeAll(async () => {
    const uri = process.env.TEST_MONGODB_URI ?? "mongodb://127.0.0.1:27017";
    const config = loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      MONGODB_URI: uri,
      MONGODB_CONTROL_DB: `fc_w3_ws_${Date.now()}`,
      REDIS_ENABLED: "false",
      WORKER_IN_PROCESS: "false",
      CHANGE_STREAMS_ENABLED: "false",
      API_KEY_HMAC_SECRET: "w3-ws-integration-secret-0123456789abcdef",
    });

    db = await connectDatabase(config, createLogger("silent"));
    bundle = createApp({ config, db, logger: createLogger("silent") });

    server = await new Promise<http.Server>((resolve) => {
      const s = bundle.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as { port: number };
    wsUrl = `ws://127.0.0.1:${addr.port}/ws/runs`;

    wsServer = new RunWebSocketServer({
      server,
      path: "/ws/runs",
      config,
      logger: createLogger("silent"),
      tenantRepo: bundle.tenantRepo,
      apiKeyRepo: bundle.apiKeyRepo,
      runRepo: bundle.runRepo,
      streamGateway: bundle.sseHub,
    });

    const tA = await bundle.tenantRepo.create({
      id: "w3_ws_a",
      slug: "w3-ws-a",
      name: "W3 WS Tenant A",
      isolationMode: "discriminator",
      planTier: "pro",
    });
    const tB = await bundle.tenantRepo.create({
      id: "w3_ws_b",
      slug: "w3-ws-b",
      name: "W3 WS Tenant B",
      isolationMode: "dedicated-db",
      planTier: "pro",
    });
    tenantAId = tA.id;
    tenantBId = tB.id;

    readKeyA = (
      await bundle.apiKeyRepo.create({
        tenantId: tA.id,
        name: "WS Reader",
        scopes: ["runs:read"],
      })
    ).plaintextKey;

    noReadScopeKeyA = (
      await bundle.apiKeyRepo.create({
        tenantId: tA.id,
        name: "No Runs Read",
        scopes: ["workflows:read"],
      })
    ).plaintextKey;

    const wf = await bundle.workflowRepo.create(tA, {
      name: "WS Trace WF",
      compensationPolicy: SagaCompensationPolicy.NONE,
    });
    const pub = await bundle.workflowRepo.publish(tA, wf.id, "test", "v1");
    const created = await bundle.runRepo.createRun({
      tenant: tA,
      workflowId: wf.id,
      workflowName: wf.name,
      versionId: pub.version.id,
      versionNumber: pub.version.versionNumber,
      graph: pub.version.executionGraph,
      compensationPolicy: wf.compensationPolicy,
      input: { orderId: "ORD-WS-1" },
      trigger: { type: "manual" },
    });
    runAId = created.run.id;
  });

  afterAll(async () => {
    await wsServer.close();
    await new Promise<void>((r) => server.close(() => r()));
    const tB = await bundle.tenantRepo.findByIdOrSlug(tenantBId);
    if (tB) {
      const bDb = await db.strategies.forTenant(tB).getDb(tB);
      await bDb.dropDatabase().catch(() => undefined);
    }
    await db.controlDb.dropDatabase().catch(() => undefined);
    await bundle.rateLimiter.close();
    await db.close();
  });

  it("rejects invalid API keys (4401) and missing runs:read scope (4403)", async () => {
    const bad = new WebSocket(`${wsUrl}?apiKey=wf_live_deadbeef_invalid`);
    const badMsg = await nextMessage(bad);
    const badClose = await waitForClose(bad);
    expect(badMsg.type).toBe("error");
    expect(badClose.code).toBe(4401);

    const noScope = new WebSocket(wsUrl, { headers: { "X-API-Key": noReadScopeKeyA } });
    const scopeMsg = await nextMessage(noScope);
    const scopeClose = await waitForClose(noScope);
    expect(scopeMsg).toMatchObject({ type: "error", code: "INSUFFICIENT_SCOPE" });
    expect(scopeClose.code).toBe(4403);
  });

  it("supports ping/pong, historical replay, live run_event streaming, and unsubscribe", async () => {
    const ws = await openWs(wsUrl, { "X-API-Key": readKeyA });
    const conn = await nextMessage(ws);
    expect(conn).toMatchObject({
      type: "connected",
      tenantId: tenantAId,
      resolvedVia: "api_key",
    });

    // Ping / pong
    ws.send(JSON.stringify({ type: "ping" }));
    const pong = await nextMessage(ws);
    expect(pong.type).toBe("pong");

    // Subscribe to Tenant A's run (replays the initial run.created event)
    const frames: WsServerMessage[] = [];
    const onMsg = (raw: WebSocket.RawData) => {
      frames.push(JSON.parse(raw.toString("utf8")) as WsServerMessage);
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ type: "subscribe", runId: runAId, afterSeq: 0 }));

    await new Promise((r) => setTimeout(r, 150));
    expect(frames.some((f) => f.type === "run_event")).toBe(true);
    expect(frames.some((f) => f.type === "subscribed" && f.runId === runAId)).toBe(true);
    expect(wsServer.getStats().activeSubscriptions).toBeGreaterThanOrEqual(1);

    // Publish live event through RunStreamGateway
    const liveEvent = {
      id: "rev_live_99",
      tenantId: tenantAId,
      runId: runAId,
      seq: 99,
      entity: "step" as const,
      nodeId: "start_1",
      fromStatus: "PENDING",
      toStatus: "RUNNING",
      type: "step.running",
      message: "Live trace step started",
      payload: {},
      timestamp: new Date().toISOString(),
    };
    bundle.sseHub.publish(tenantAId, runAId, liveEvent);
    await new Promise((r) => setTimeout(r, 80));

    expect(
      frames.some(
        (f) => f.type === "run_event" && f.event.id === "rev_live_99"
      )
    ).toBe(true);

    // Unsubscribe stops further delivery
    const countBefore = frames.length;
    ws.send(JSON.stringify({ type: "unsubscribe", runId: runAId }));
    await new Promise((r) => setTimeout(r, 80));
    bundle.sseHub.publish(tenantAId, runAId, { ...liveEvent, id: "rev_after_unsub", seq: 100 });
    await new Promise((r) => setTimeout(r, 80));
    expect(
      frames.slice(countBefore).some(
        (f) => f.type === "run_event" && f.event.id === "rev_after_unsub"
      )
    ).toBe(false);

    ws.close();
  });

  it("blocks cross-tenant run subscriptions over WebSocket", async () => {
    const wsB = await openWs(wsUrl, { "X-Tenant-Id": tenantBId });
    const connB = await nextMessage(wsB);
    expect(connB).toMatchObject({ type: "connected", tenantId: tenantBId });

    wsB.send(JSON.stringify({ type: "subscribe", runId: runAId }));
    const errMsg = await nextMessage(wsB);
    expect(errMsg).toMatchObject({
      type: "error",
      code: "RUN_NOT_FOUND",
      runId: runAId,
    });
    wsB.close();
  });
});
