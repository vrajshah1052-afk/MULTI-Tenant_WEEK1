import express from "express";
import cors from "cors";
import helmet from "helmet";
import type { AppConfig } from "./config.js";
import type { DatabaseHandle } from "./db/connection.js";
import type { Logger } from "./logger.js";
import { createErrorHandler, notFoundHandler } from "./errors.js";
import { requestIdMiddleware } from "./middleware/requestId.js";
import { createLoggingMiddleware } from "./middleware/logging.js";
import { createTenantContextMiddleware } from "./middleware/tenantContext.js";
import { createRateLimitMiddleware } from "./middleware/rateLimit.js";
import { TenantRepository } from "./repositories/tenantRepo.js";
import { ApiKeyRepository } from "./repositories/apiKeyRepo.js";
import { WorkflowRepository } from "./repositories/workflowRepo.js";
import { AuditRepository } from "./repositories/auditRepo.js";
import { RunRepository } from "./repositories/runRepo.js";
import { RateLimiterService } from "./security/rateLimiter.js";
import { StateMachineEngine } from "./engine/stateMachine.js";
import { EngineMetrics } from "./engine/metrics.js";
import { SseRunStreamHub } from "./engine/sseHub.js";
import { WorkflowExecutor } from "./engine/executor.js";
import { SafeJsonScriptRunner } from "./engine/scriptRunner.js";
import { SandboxedScriptRunner } from "./engine/sandbox/sandboxedScriptRunner.js";
import { WorkflowWorker } from "./engine/worker.js";
import { ChangeStreamManager } from "./engine/changeStreamManager.js";
import { createHealthRouter } from "./routes/health.js";
import { createTenantsRouter } from "./routes/tenants.js";
import { createApiKeysRouter } from "./routes/apiKeys.js";
import { createWorkflowsRouter } from "./routes/workflows.js";
import { createRunsRouter } from "./routes/runs.js";
import { createEventsRouter } from "./routes/events.js";
import { createMetricsRouter } from "./routes/metrics.js";
import { createChaosRouter } from "./routes/chaos.js";
import { createShowcaseRouter } from "./routes/showcase.js";
import { createSandboxRouter } from "./routes/sandbox.js";
import { createPlaygroundRouter } from "./routes/playground.js";
import { createAuditRouter } from "./routes/audit.js";
import { createDashboardRouter } from "./routes/dashboard.js";

export interface AppBundle {
  app: express.Express;
  tenantRepo: TenantRepository;
  apiKeyRepo: ApiKeyRepository;
  workflowRepo: WorkflowRepository;
  auditRepo: AuditRepository;
  runRepo: RunRepository;
  stateMachine: StateMachineEngine;
  metrics: EngineMetrics;
  sseHub: SseRunStreamHub;
  executor: WorkflowExecutor;
  worker: WorkflowWorker;
  changeStreamManager: ChangeStreamManager;
  rateLimiter: RateLimiterService;
  setChangeStreamsActive: (active: boolean) => void;
}

export function createApp(deps: {
  config: AppConfig;
  db: DatabaseHandle;
  logger: Logger;
  rateLimiter?: RateLimiterService;
}): AppBundle {
  const { config, db, logger } = deps;

  const tenantRepo = new TenantRepository(db.controlDb, db.strategies);
  const apiKeyRepo = new ApiKeyRepository(
    db.controlDb,
    config.API_KEY_HMAC_SECRET,
    config.API_KEY_GRACE_WINDOW_SECONDS
  );
  const workflowRepo = new WorkflowRepository(db.strategies);
  const auditRepo = new AuditRepository(db.strategies);
  const metrics = new EngineMetrics();
  const stateMachine = new StateMachineEngine(db.strategies, db.supportsTransactions);
  const runRepo = new RunRepository(db.strategies, stateMachine, metrics);
  const sseHub = new SseRunStreamHub();

  let streamsActive = false;

  const scriptRunner = config.SANDBOX_ENABLED
    ? new SandboxedScriptRunner({
        timeoutMs: config.SANDBOX_TIMEOUT_MS,
        maxOldGenerationSizeMb: config.SANDBOX_MAX_HEAP_MB,
        maxOutputBytes: config.SANDBOX_MAX_OUTPUT_BYTES,
      })
    : new SafeJsonScriptRunner();

  const executor = new WorkflowExecutor({
    config,
    logger,
    workflowRepo,
    runRepo,
    auditRepo,
    stateMachine,
    metrics,
    scriptRunner,
    onEventPublished: (tenantId, runId, ev) => {
      // Publish directly for instant updates even when change streams are disabled
      if (!streamsActive) {
        sseHub.publish(tenantId, runId, ev as never);
      }
    },
  });

  const worker = new WorkflowWorker({
    tenantRepo,
    runRepo,
    executor,
    logger,
    pollIntervalMs: config.WORKER_POLL_INTERVAL_MS,
    leaseMs: config.WORKER_LEASE_MS,
    heartbeatMs: config.WORKER_HEARTBEAT_MS,
  });

  const changeStreamManager = new ChangeStreamManager({
    db,
    tenantRepo,
    workflowRepo,
    runRepo,
    sseHub,
    metrics,
    logger,
    onWorkerWake: () => worker.wake(),
  });

  const rateLimiter =
    deps.rateLimiter ??
    new RateLimiterService({
      redisUrl: config.REDIS_URL,
      redisEnabled: config.REDIS_ENABLED,
      logger,
    });

  const app = express();
  app.disable("x-powered-by");

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (config.CORS_ORIGINS.includes(origin) || config.NODE_ENV !== "production") {
          return cb(null, true);
        }
        return cb(new Error("CORS origin denied"));
      },
      credentials: true,
      exposedHeaders: [
        "X-Request-Id",
        "X-Tenant-Id",
        "X-Tenant-Isolation",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        "X-RateLimit-Scope",
        "X-RateLimit-Store",
        "Retry-After",
      ],
    })
  );
  app.use(express.json({ limit: "2mb" }));
  app.use(requestIdMiddleware);
  app.use(createLoggingMiddleware(logger));

  const api = express.Router();

  // Public / control-plane routes
  api.use("/health", createHealthRouter(db, rateLimiter));
  api.use(
    "/metrics",
    createMetricsRouter({
      metrics,
      changeStreamManager,
      sseHub,
      changeStreamsActive: () => streamsActive,
    })
  );
  api.use(
    "/tenants",
    createTenantsRouter({
      tenantRepo,
      strategies: db.strategies,
      auditRepo,
      rateLimiter,
    })
  );
  api.use("/mock-partners", createChaosRouter(config));
  api.use(
    "/showcase",
    createShowcaseRouter({
      config,
      db,
      tenantRepo,
      workflowRepo,
      runRepo,
      auditRepo,
      executor,
      changeStreamManager,
      onWorkerWake: () => worker.wake(),
    })
  );

  // Tenant-scoped routes (resolve tenant -> enforce rate limit)
  const tenantContext = createTenantContextMiddleware({
    config,
    tenantRepo,
    apiKeyRepo,
    strategies: db.strategies,
  });
  const tenantRateLimit = createRateLimitMiddleware(rateLimiter);

  api.use(
    "/dashboard",
    tenantContext,
    createDashboardRouter({ workflowRepo, apiKeyRepo, auditRepo, runRepo })
  );
  api.use("/api-keys", tenantContext, tenantRateLimit, createApiKeysRouter({ apiKeyRepo, auditRepo }));
  api.use("/workflows", tenantContext, tenantRateLimit, createWorkflowsRouter({ workflowRepo, auditRepo }));
  api.use(
    "/runs",
    tenantContext,
    tenantRateLimit,
    createRunsRouter({
      config,
      workflowRepo,
      runRepo,
      auditRepo,
      stateMachine,
      executor,
      sseHub,
      onWorkerWake: () => worker.wake(),
    })
  );
  api.use(
    "/events",
    tenantContext,
    tenantRateLimit,
    createEventsRouter({
      runRepo,
      auditRepo,
      changeStreamManager,
      changeStreamsActive: () => streamsActive,
    })
  );
  api.use(
    "/sandbox",
    tenantContext,
    tenantRateLimit,
    createSandboxRouter({
      scriptRunner,
      auditRepo,
      limits: {
        timeoutMs: config.SANDBOX_TIMEOUT_MS,
        maxHeapMb: config.SANDBOX_MAX_HEAP_MB,
        maxOutputBytes: config.SANDBOX_MAX_OUTPUT_BYTES,
      },
    })
  );
  api.use("/audit-logs", tenantContext, tenantRateLimit, createAuditRouter(auditRepo));
  api.use("/playground", tenantContext, createPlaygroundRouter(rateLimiter));

  app.use("/api/v1", api);

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return {
    app,
    tenantRepo,
    apiKeyRepo,
    workflowRepo,
    auditRepo,
    runRepo,
    stateMachine,
    metrics,
    sseHub,
    executor,
    worker,
    changeStreamManager,
    rateLimiter,
    setChangeStreamsActive: (active: boolean) => {
      streamsActive = active;
    },
  };
}
