import type {
  ApiErrorResponse,
  ApiKeyCreateResponse,
  ApiKeyDTO,
  ApiKeyScope,
  AuditLogDTO,
  DashboardStatsDTO,
  IsolationMode,
  LeakTestReport,
  PlanTier,
  SagaCompensationPolicy,
  TenantDTO,
  TenantStatus,
  ValidationResult,
  WorkflowDTO,
  WorkflowGraphInput,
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
