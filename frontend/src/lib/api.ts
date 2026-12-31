import type {
  ApiErrorResponse,
  ApiKeyCreateResponse,
  ApiKeyDTO,
  ApiKeyScope,
  AttackProbeReportDTO,
  AuditLogDTO,
  BenchmarkReportDTO,
  ChaosPreset,
  DashboardStatsDTO,
  DuelSummaryDTO,
  ExecutionGraph,
  IsolationMode,
  LeakTestReport,
  PartnerChaosConfig,
  PlanTier,
  RunEventDTO,
  RunStatus,
  SagaCompensationPolicy,
  StepRunDTO,
  StorageProofDTO,
  TenantDTO,
  TenantStatus,
  TriggerEventDTO,
  ValidationResult,
  WorkflowDTO,
  WorkflowGraphInput,
  WorkflowRunDTO,
  WorkflowTriggerDef,
  WorkflowVersionDTO,
} from "@flowcraft/shared";
import { useAppStore } from "@/stores/appStore";

export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000/api/v1";

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly requestId?: string;
  public readonly headers: Headers;

  constructor(
    status: number,
    code: string,
    message: string,
    headers: Headers,
    details?: unknown,
    requestId?: string
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.headers = headers;
  }
}

export interface RawApiResponse<T> {
  data: T;
  headers: Headers;
  status: number;
  durationMs: number;
}

async function request<T>(
  path: string,
  options: RequestInit & { tenantId?: string; apiKey?: string; skipTenant?: boolean } = {}
): Promise<RawApiResponse<T>> {
  const state = useAppStore.getState();
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (!options.skipTenant) {
    const keyToUse = options.apiKey ?? state.activeApiKey;
    const tenantToUse = options.tenantId ?? state.activeTenant?.id;
    if (keyToUse) {
      headers.set("X-API-Key", keyToUse);
    }
    if (tenantToUse) {
      headers.set("X-Tenant-Id", tenantToUse);
    }
  }

  const started = performance.now();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });
  const durationMs = Math.round((performance.now() - started) * 10) / 10;

  if (res.status === 204) {
    return {
      data: undefined as T,
      headers: res.headers,
      status: res.status,
      durationMs,
    };
  }

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const errPayload = json as ApiErrorResponse | null;
    throw new ApiClientError(
      res.status,
      errPayload?.error?.code ?? "REQUEST_FAILED",
      errPayload?.error?.message ?? `Request failed (${res.status})`,
      res.headers,
      errPayload?.error?.details ?? json,
      errPayload?.error?.requestId
    );
  }

  return {
    data: json as T,
    headers: res.headers,
    status: res.status,
    durationMs,
  };
}

export const api = {
  health: () =>
    request<{
      status: string;
      services: {
        mongodb: string;
        rateLimitStore: "redis" | "memory";
        redisConnected: boolean;
      };
    }>("/health", { skipTenant: true }).then((r) => r.data),

  tenants: {
    list: () =>
      request<{ tenants: TenantDTO[] }>("/tenants", { skipTenant: true }).then(
        (r) => r.data.tenants
      ),
    create: (body: {
      slug: string;
      name: string;
      isolationMode: IsolationMode;
      planTier: PlanTier;
    }) =>
      request<{ tenant: TenantDTO }>("/tenants", {
        method: "POST",
        body: JSON.stringify(body),
        skipTenant: true,
      }).then((r) => r.data.tenant),
    update: (
      id: string,
      body: Partial<{
        name: string;
        isolationMode: IsolationMode;
        planTier: PlanTier;
        status: TenantStatus;
      }>
    ) =>
      request<{ tenant: TenantDTO }>(`/tenants/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
        skipTenant: true,
      }).then((r) => r.data.tenant),
    diagnostics: () =>
      request<{
        totalTenants: number;
        byMode: { discriminator: number; dedicatedDb: number };
        strategies: {
          discriminator: Record<string, unknown>;
          dedicatedDb: {
            strategy: string;
            guardActive: boolean;
            pool: {
              activeConnections: number;
              maxConnections: number;
              evictions: number;
              cacheHits: number;
              cacheMisses: number;
              databases: Array<{ dbName: string; tenantId: string; idleMs: number }>;
            };
            health: { healthy: boolean; checked: number; failed: string[] };
          };
        };
        rateLimiter: {
          storeMode: "redis" | "memory";
          redisConnected: boolean;
          totalChecks: number;
          totalBlocked: number;
          fallbackActivations: number;
        };
      }>("/tenants/diagnostics", { skipTenant: true }).then((r) => r.data),
    runLeakTest: () =>
      request<LeakTestReport>("/tenants/leak-test", {
        method: "POST",
        skipTenant: true,
      }).then((r) => r.data),
  },

  dashboard: {
    getStats: () =>
      request<{ stats: DashboardStatsDTO }>("/dashboard").then(
        (r) => r.data.stats
      ),
    getOverview: () =>
      request<{
        stats: DashboardStatsDTO;
        runStats: {
          totalRuns: number;
          runsToday: number;
          successRate: number;
          compensations: number;
          avgDurationMs: number;
          byStatus: Record<string, number>;
          recentFailures: WorkflowRunDTO[];
        };
      }>("/dashboard").then((r) => r.data),
  },

  workflows: {
    list: () =>
      request<{ workflows: WorkflowDTO[] }>("/workflows").then(
        (r) => r.data.workflows
      ),
    get: (id: string) =>
      request<{ workflow: WorkflowDTO }>(`/workflows/${id}`).then(
        (r) => r.data.workflow
      ),
    create: (body: {
      name: string;
      description?: string;
      tags?: string[];
      compensationPolicy?: SagaCompensationPolicy;
      draft?: WorkflowGraphInput;
    }) =>
      request<{ workflow: WorkflowDTO }>("/workflows", {
        method: "POST",
        body: JSON.stringify(body),
      }).then((r) => r.data.workflow),
    update: (
      id: string,
      body: Partial<{
        name: string;
        description: string;
        tags: string[];
        compensationPolicy: SagaCompensationPolicy;
        draft: WorkflowGraphInput;
      }>
    ) =>
      request<{ workflow: WorkflowDTO }>(`/workflows/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }).then((r) => r.data.workflow),
    remove: (id: string) =>
      request<void>(`/workflows/${id}`, { method: "DELETE" }),
    validate: (id: string, graph?: WorkflowGraphInput) =>
      request<ValidationResult>(`/workflows/${id}/validate`, {
        method: "POST",
        body: JSON.stringify(graph ?? {}),
      }).then((r) => r.data),
    publish: (id: string, notes: string) =>
      request<{ workflow: WorkflowDTO; version: WorkflowVersionDTO }>(
        `/workflows/${id}/publish`,
        {
          method: "POST",
          body: JSON.stringify({ notes }),
        }
      ).then((r) => r.data),
    versions: (id: string) =>
      request<{ versions: WorkflowVersionDTO[] }>(`/workflows/${id}/versions`).then(
        (r) => r.data.versions
      ),
    restoreVersion: (id: string, versionNumber: number) =>
      request<{ workflow: WorkflowDTO }>(
        `/workflows/${id}/versions/${versionNumber}/restore`,
        { method: "POST" }
      ).then((r) => r.data.workflow),
    getTriggers: (id: string) =>
      request<{ triggers: WorkflowTriggerDef[] }>(`/workflows/${id}/triggers`).then(
        (r) => r.data.triggers
      ),
    updateTriggers: (id: string, triggers: WorkflowTriggerDef[]) =>
      request<{ workflow: WorkflowDTO; triggers: WorkflowTriggerDef[] }>(
        `/workflows/${id}/triggers`,
        {
          method: "PUT",
          body: JSON.stringify({ triggers }),
        }
      ).then((r) => r.data),
  },

  runs: {
    list: (params?: {
      status?: RunStatus | "";
      workflowId?: string;
      triggerType?: string;
      search?: string;
      limit?: number;
      offset?: number;
    }) => {
      const qs = new URLSearchParams();
      if (params?.status) qs.set("status", params.status);
      if (params?.workflowId) qs.set("workflowId", params.workflowId);
      if (params?.triggerType) qs.set("triggerType", params.triggerType);
      if (params?.search) qs.set("search", params.search);
      if (params?.limit) qs.set("limit", String(params.limit));
      if (params?.offset) qs.set("offset", String(params.offset));
      const q = qs.toString() ? `?${qs.toString()}` : "";
      return request<{ runs: WorkflowRunDTO[]; total: number }>(`/runs${q}`).then(
        (r) => r.data
      );
    },
    get: (id: string) =>
      request<{
        run: WorkflowRunDTO;
        steps: StepRunDTO[];
        events: RunEventDTO[];
        executionGraph: ExecutionGraph | null;
      }>(`/runs/${id}`).then((r) => r.data),
    create: (body: {
      workflowId: string;
      versionNumber?: number;
      input: Record<string, unknown>;
      idempotencyKey?: string;
    }) =>
      request<{ run: WorkflowRunDTO; deduplicated: boolean }>("/runs", {
        method: "POST",
        body: JSON.stringify(body),
      }).then((r) => r.data),
    cancel: (id: string, reason?: string, compensate = true) =>
      request<{ run: WorkflowRunDTO }>(`/runs/${id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason, compensate }),
      }).then((r) => r.data.run),
  },

  events: {
    list: (limit = 30) =>
      request<{ events: TriggerEventDTO[] }>(`/events?limit=${limit}`).then(
        (r) => r.data.events
      ),
    ingest: (body: {
      type: string;
      payload: Record<string, unknown>;
      source: string;
      dedupeKey: string;
    }) =>
      request<{
        event: TriggerEventDTO;
        deduplicated: boolean;
        changeStreamMode: string;
        dispatchedRunIds: string[];
      }>("/events", {
        method: "POST",
        body: JSON.stringify(body),
      }).then((r) => r.data),
  },

  metrics: {
    get: () =>
      request<{
        counters: Record<string, number>;
        latency: {
          eventToPending: { count: number; p50Ms: number; p95Ms: number; avgMs: number };
          pendingToRunning: { count: number; p50Ms: number; p95Ms: number; avgMs: number };
          totalRunDuration: { count: number; p50Ms: number; p95Ms: number; avgMs: number };
          queryByMode: {
            discriminator: { count: number; p50Ms: number; p95Ms: number; avgMs: number };
            dedicatedDb: { count: number; p50Ms: number; p95Ms: number; avgMs: number };
          };
        };
        changeStreams: {
          active: boolean;
          watcherId: string | null;
          recentEvents: Array<{
            nsDb: string;
            collection: string;
            tenantId: string;
            eventType?: string;
            timestamp: string;
          }>;
        };
        sse: { activeSubscriptions: number };
      }>("/metrics", { skipTenant: true }).then((r) => r.data),
  },

  chaos: {
    get: (tenantId?: string) => {
      const qs = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : "";
      return request<{ chaos: PartnerChaosConfig }>(`/mock-partners/chaos${qs}`, {
        skipTenant: true,
      }).then((r) => r.data.chaos);
    },
    update: (body: Partial<PartnerChaosConfig> & { tenantId?: string; preset?: ChaosPreset }) =>
      request<{ chaos: PartnerChaosConfig }>("/mock-partners/chaos", {
        method: "POST",
        body: JSON.stringify(body),
        skipTenant: true,
      }).then((r) => r.data.chaos),
    reset: (tenantId: string) =>
      request<{ chaos: PartnerChaosConfig }>("/mock-partners/chaos/reset", {
        method: "POST",
        body: JSON.stringify({ tenantId }),
        skipTenant: true,
      }).then((r) => r.data.chaos),
  },

  showcase: {
    startDuel: (body: { preset: ChaosPreset; payload?: Record<string, unknown> }) =>
      request<{
        duelId: string;
        preset: ChaosPreset;
        runIds: { shared: string; dedicated: string };
        graphHashes: { shared: string; dedicated: string };
      }>("/showcase/duels", {
        method: "POST",
        body: JSON.stringify(body),
        skipTenant: true,
        headers: {
          "X-Platform-Admin-Token": useAppStore.getState().platformAdminToken,
        },
      }).then((r) => r.data),
    getDuel: (id: string) =>
      request<DuelSummaryDTO>(`/showcase/duels/${id}`, {
        skipTenant: true,
        headers: {
          "X-Platform-Admin-Token": useAppStore.getState().platformAdminToken,
        },
      }).then((r) => r.data),
    getStorageProof: (id: string) =>
      request<StorageProofDTO>(`/showcase/duels/${id}/storage-proof`, {
        skipTenant: true,
        headers: {
          "X-Platform-Admin-Token": useAppStore.getState().platformAdminToken,
        },
      }).then((r) => r.data),
    runAttackProbe: (id: string) =>
      request<AttackProbeReportDTO>(`/showcase/duels/${id}/attack-probe`, {
        method: "POST",
        skipTenant: true,
        headers: {
          "X-Platform-Admin-Token": useAppStore.getState().platformAdminToken,
        },
      }).then((r) => r.data),
    runBenchmarks: (iterations: number, preset: ChaosPreset = "happy_path") =>
      request<BenchmarkReportDTO>("/showcase/benchmarks", {
        method: "POST",
        body: JSON.stringify({ iterations, preset }),
        skipTenant: true,
        headers: {
          "X-Platform-Admin-Token": useAppStore.getState().platformAdminToken,
        },
      }).then((r) => r.data),
  },

  apiKeys: {
    list: () =>
      request<{ keys: ApiKeyDTO[] }>("/api-keys").then((r) => r.data.keys),
    create: (body: {
      name: string;
      scopes: ApiKeyScope[];
      expiresInDays?: number | null;
    }) =>
      request<ApiKeyCreateResponse>("/api-keys", {
        method: "POST",
        body: JSON.stringify(body),
      }).then((r) => r.data),
    rotate: (id: string, graceWindowSeconds?: number) =>
      request<{ newKey: ApiKeyCreateResponse; oldKey: ApiKeyDTO }>(
        `/api-keys/${id}/rotate`,
        {
          method: "POST",
          body: JSON.stringify({ graceWindowSeconds }),
        }
      ).then((r) => r.data),
    revoke: (id: string) =>
      request<{ key: ApiKeyDTO }>(`/api-keys/${id}/revoke`, {
        method: "POST",
      }).then((r) => r.data.key),
  },

  audit: {
    list: (limit = 50) =>
      request<{ logs: AuditLogDTO[] }>(`/audit-logs?limit=${limit}`).then(
        (r) => r.data.logs
      ),
  },

  sandbox: {
    info: () =>
      request<{
        engine: string;
        limits: { timeoutMs: number; maxHeapMb: number; maxOutputBytes: number };
        supportedLanguages: string[];
      }>("/sandbox/info").then((r) => r.data),
    execute: (body: {
      language: "javascript" | "jsonata" | "json-logic";
      expression: string;
      context: { input: Record<string, unknown>; steps?: Record<string, unknown> };
    }) =>
      request<{
        output: Record<string, unknown>;
        durationMs: number;
        engine: string;
      }>("/sandbox/execute", {
        method: "POST",
        body: JSON.stringify(body),
      }).then((r) => r.data),
  },

  playground: {
    ping: (apiKey?: string) =>
      request<{
        ok: boolean;
        tenantId: string;
        planTier: PlanTier;
        resolvedVia: string;
        timestamp: string;
      }>("/playground/ping", { apiKey }),
    status: () =>
      request<{
        tenant: TenantDTO;
        plan: {
          tier: PlanTier;
          label: string;
          tenantRequestsPerWindow: number;
          keyRequestsPerWindow: number;
          windowSeconds: number;
        };
        metrics: {
          storeMode: "redis" | "memory";
          redisConnected: boolean;
          totalChecks: number;
          totalBlocked: number;
          fallbackActivations: number;
        };
      }>("/playground/status").then((r) => r.data),
    reset: () =>
      request<{ reset: boolean }>("/playground/reset", { method: "POST" }).then(
        (r) => r.data
      ),
  },
};
