import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { z } from "zod";
import type { ApiKeyDTO, RunEventDTO, RunStreamGateway, TenantDTO } from "@flowcraft/shared";
import type { AppConfig } from "../config.js";
import type { Logger } from "../logger.js";
import type { TenantRepository } from "../repositories/tenantRepo.js";
import type { ApiKeyRepository } from "../repositories/apiKeyRepo.js";
import type { RunRepository } from "../repositories/runRepo.js";
import {
  isApiKeyActive,
  parseApiKey,
  verifyApiKeyHash,
} from "../security/apiKey.js";

const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("subscribe"),
    runId: z.string().min(1).max(120),
    afterSeq: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal("unsubscribe"),
    runId: z.string().min(1).max(120),
  }),
  z.object({
    type: z.literal("ping"),
  }),
]);

export type WsServerMessage =
  | {
      type: "connected";
      tenantId: string;
      isolationMode: TenantDTO["isolationMode"];
      resolvedVia: "api_key" | "header" | "query";
    }
  | { type: "subscribed"; runId: string; replayed: number }
  | { type: "unsubscribed"; runId: string }
  | { type: "run_event"; runId: string; event: RunEventDTO }
  | { type: "pong"; timestamp: string }
  | { type: "error"; code: string; message: string; runId?: string };

interface ClientSessionState {
  tenant: TenantDTO;
  apiKey: ApiKeyDTO | null;
  resolvedVia: "api_key" | "header" | "query";
  subscriptions: Map<string, () => void>;
  isAlive: boolean;
}

class WsAuthError extends Error {
  public readonly closeCode: number;
  public readonly errorCode: string;

  constructor(closeCode: number, errorCode: string, message: string) {
    super(message);
    this.closeCode = closeCode;
    this.errorCode = errorCode;
  }
}

function sendJson(socket: WebSocket, msg: WsServerMessage): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(msg));
  }
}

function headerString(req: IncomingMessage, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (typeof val === "string") return val.trim() || undefined;
  if (Array.isArray(val) && val[0]) return val[0].trim() || undefined;
  return undefined;
}

/**
 * Week 3 Day 3 (Task 2): Bidirectional WebSocket gateway implementing live node execution
 * tracing alongside SSE by subscribing to RunStreamGateway channels keyed per `${tenantId}:${runId}`.
 */
export class RunWebSocketServer {
  private readonly wss: WebSocketServer;
  private readonly config: AppConfig;
  private readonly logger: Logger;
  private readonly tenantRepo: TenantRepository;
  private readonly apiKeyRepo: ApiKeyRepository;
  private readonly runRepo: RunRepository;
  private readonly streamGateway: RunStreamGateway;
  private readonly sessions = new Map<WebSocket, ClientSessionState>();
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(deps: {
    server: Server;
    path?: string;
    config: AppConfig;
    logger: Logger;
    tenantRepo: TenantRepository;
    apiKeyRepo: ApiKeyRepository;
    runRepo: RunRepository;
    streamGateway: RunStreamGateway;
    heartbeatIntervalMs?: number;
  }) {
    this.config = deps.config;
    this.logger = deps.logger;
    this.tenantRepo = deps.tenantRepo;
    this.apiKeyRepo = deps.apiKeyRepo;
    this.runRepo = deps.runRepo;
    this.streamGateway = deps.streamGateway;

    this.wss = new WebSocketServer({
      server: deps.server,
      path: deps.path ?? "/ws/runs",
    });

    this.wss.on("connection", (socket, req) => {
      void this.handleConnection(socket, req);
    });

    const intervalMs = deps.heartbeatIntervalMs ?? 25_000;
    this.heartbeatTimer = setInterval(() => {
      for (const [socket, state] of this.sessions.entries()) {
        if (!state.isAlive) {
          this.cleanupSocket(socket);
          socket.terminate();
          continue;
        }
        state.isAlive = false;
        socket.ping();
      }
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  private async authenticateRequest(req: IncomingMessage): Promise<{
    tenant: TenantDTO;
    apiKey: ApiKeyDTO | null;
    resolvedVia: "api_key" | "header" | "query";
  }> {
    const url = new URL(req.url ?? "/ws/runs", "http://localhost");
    const authHeader = headerString(req, "authorization");
    const bearer =
      authHeader && authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : undefined;
    const rawKey =
      headerString(req, "x-api-key") ??
      (bearer?.startsWith("wf_live_") ? bearer : undefined) ??
      url.searchParams.get("apiKey")?.trim() ??
      undefined;

    if (rawKey) {
      const parsed = parseApiKey(rawKey);
      if (!parsed) {
        throw new WsAuthError(4401, "INVALID_API_KEY", "Malformed API key format.");
      }
      const candidates = await this.apiKeyRepo.findRecordsByPrefix(parsed.prefix);
      const match = candidates.find((rec) =>
        verifyApiKeyHash(parsed.fullKey, rec.keyHash, this.config.API_KEY_HMAC_SECRET)
      );
      if (!match) {
        throw new WsAuthError(4401, "INVALID_API_KEY", "API key is invalid.");
      }
      const statusCheck = isApiKeyActive(match);
      if (!statusCheck.valid) {
        throw new WsAuthError(
          4401,
          "API_KEY_INACTIVE",
          statusCheck.reason ?? "API key is inactive."
        );
      }
      const dto = this.apiKeyRepo.toDTO(match);
      if (!dto.scopes.includes("runs:read") && !dto.scopes.includes("tenant:admin")) {
        throw new WsAuthError(
          4403,
          "INSUFFICIENT_SCOPE",
          'API key is missing required scope "runs:read".'
        );
      }
      const tenant = await this.tenantRepo.findByIdOrSlug(match.tenantId);
      if (!tenant) {
        throw new WsAuthError(4401, "TENANT_NOT_FOUND", "API key references an unknown tenant.");
      }
      if (tenant.status === "suspended") {
        throw new WsAuthError(4403, "TENANT_SUSPENDED", `Tenant "${tenant.slug}" is suspended.`);
      }
      void this.apiKeyRepo.touchLastUsed(match.id);
      return { tenant, apiKey: dto, resolvedVia: "api_key" };
    }

    if (this.config.ALLOW_HEADER_TENANT_FALLBACK) {
      const headerTenant = headerString(req, "x-tenant-id");
      const queryTenant = url.searchParams.get("tenantId")?.trim() || undefined;
      const tenantHint = headerTenant ?? queryTenant;
      if (tenantHint) {
        const tenant = await this.tenantRepo.findByIdOrSlug(tenantHint);
        if (!tenant) {
          throw new WsAuthError(4404, "TENANT_NOT_FOUND", `Tenant "${tenantHint}" not found.`);
        }
        if (tenant.status === "suspended") {
          throw new WsAuthError(4403, "TENANT_SUSPENDED", `Tenant "${tenant.slug}" is suspended.`);
        }
        return {
          tenant,
          apiKey: null,
          resolvedVia: headerTenant ? "header" : "query",
        };
      }
    }

    throw new WsAuthError(
      4400,
      "TENANT_REQUIRED",
      "Supply an API key or tenantId to open a WebSocket trace stream."
    );
  }

  private async handleConnection(socket: WebSocket, req: IncomingMessage): Promise<void> {
    try {
      const auth = await this.authenticateRequest(req);
      const state: ClientSessionState = {
        ...auth,
        subscriptions: new Map(),
        isAlive: true,
      };
      this.sessions.set(socket, state);

      socket.on("pong", () => {
        state.isAlive = true;
      });
      socket.on("message", (raw) => {
        void this.handleMessage(socket, state, raw);
      });
      socket.on("close", () => {
        this.cleanupSocket(socket);
      });
      socket.on("error", () => {
        this.cleanupSocket(socket);
      });

      sendJson(socket, {
        type: "connected",
        tenantId: state.tenant.id,
        isolationMode: state.tenant.isolationMode,
        resolvedVia: state.resolvedVia,
      });
    } catch (err) {
      const closeCode = err instanceof WsAuthError ? err.closeCode : 1011;
      const errorCode = err instanceof WsAuthError ? err.errorCode : "INTERNAL_ERROR";
      const message = err instanceof Error ? err.message : "Authentication failed.";
      sendJson(socket, { type: "error", code: errorCode, message });
      socket.close(closeCode, errorCode);
    }
  }

  private async handleMessage(
    socket: WebSocket,
    state: ClientSessionState,
    raw: RawData
  ): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(raw.toString("utf8"));
    } catch {
      sendJson(socket, {
        type: "error",
        code: "INVALID_JSON",
        message: "WebSocket frame must be valid JSON.",
      });
      return;
    }

    const parsed = clientMessageSchema.safeParse(json);
    if (!parsed.success) {
      sendJson(socket, {
        type: "error",
        code: "INVALID_MESSAGE",
        message: parsed.error.issues.map((i) => i.message).join("; "),
      });
      return;
    }

    const msg = parsed.data;
    if (msg.type === "ping") {
      sendJson(socket, { type: "pong", timestamp: new Date().toISOString() });
      return;
    }

    if (msg.type === "unsubscribe") {
      const unsub = state.subscriptions.get(msg.runId);
      if (unsub) {
        unsub();
        state.subscriptions.delete(msg.runId);
      }
      sendJson(socket, { type: "unsubscribed", runId: msg.runId });
      return;
    }

    // Tenant-scoped authorization check before replay or live subscription
    const run = await this.runRepo.getRunById(state.tenant, msg.runId);
    if (!run) {
      sendJson(socket, {
        type: "error",
        code: "RUN_NOT_FOUND",
        runId: msg.runId,
        message: `Run "${msg.runId}" not found in tenant scope.`,
      });
      return;
    }

    // Replace existing subscription for the same runId cleanly
    const prevUnsub = state.subscriptions.get(msg.runId);
    if (prevUnsub) prevUnsub();

    const replay = await this.runRepo.getEvents(
      state.tenant,
      msg.runId,
      msg.afterSeq ?? 0
    );
    const replayedSeqs = new Set<number>();
    for (const ev of replay) {
      replayedSeqs.add(ev.seq);
      sendJson(socket, { type: "run_event", runId: msg.runId, event: ev });
    }

    const unsub = this.streamGateway.subscribe(state.tenant.id, msg.runId, (ev) => {
      if (replayedSeqs.has(ev.seq)) {
        replayedSeqs.delete(ev.seq);
        return;
      }
      sendJson(socket, { type: "run_event", runId: msg.runId, event: ev });
    });
    state.subscriptions.set(msg.runId, unsub);

    sendJson(socket, {
      type: "subscribed",
      runId: msg.runId,
      replayed: replay.length,
    });
  }

  private cleanupSocket(socket: WebSocket): void {
    const state = this.sessions.get(socket);
    if (!state) return;
    for (const unsub of state.subscriptions.values()) unsub();
    state.subscriptions.clear();
    this.sessions.delete(socket);
  }

  getStats(): { activeConnections: number; activeSubscriptions: number } {
    let activeSubscriptions = 0;
    for (const s of this.sessions.values()) {
      activeSubscriptions += s.subscriptions.size;
    }
    return {
      activeConnections: this.sessions.size,
      activeSubscriptions,
    };
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const socket of Array.from(this.sessions.keys())) {
      this.cleanupSocket(socket);
      socket.close(1001, "SERVER_SHUTDOWN");
    }
    await new Promise<void>((resolve) => {
      this.wss.close((err) => {
        if (err) {
          this.logger.warn({ err }, "Error closing WebSocket server");
        }
        resolve();
      });
    });
  }
}
