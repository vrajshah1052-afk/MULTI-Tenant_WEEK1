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
import { RateLimiterService } from "./security/rateLimiter.js";
import { createHealthRouter } from "./routes/health.js";
import { createTenantsRouter } from "./routes/tenants.js";
import { createApiKeysRouter } from "./routes/apiKeys.js";
import { createWorkflowsRouter } from "./routes/workflows.js";
import { createPlaygroundRouter } from "./routes/playground.js";
import { createAuditRouter } from "./routes/audit.js";
import { createDashboardRouter } from "./routes/dashboard.js";

export interface AppBundle {
  app: express.Express;
  tenantRepo: TenantRepository;
  apiKeyRepo: ApiKeyRepository;
  workflowRepo: WorkflowRepository;
  auditRepo: AuditRepository;
  rateLimiter: RateLimiterService;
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
    "/tenants",
    createTenantsRouter({
      tenantRepo,
      strategies: db.strategies,
      auditRepo,
      rateLimiter,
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

  api.use("/dashboard", tenantContext, createDashboardRouter({ workflowRepo, apiKeyRepo, auditRepo }));
  api.use("/api-keys", tenantContext, tenantRateLimit, createApiKeysRouter({ apiKeyRepo, auditRepo }));
  api.use("/workflows", tenantContext, tenantRateLimit, createWorkflowsRouter({ workflowRepo, auditRepo }));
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
    rateLimiter,
  };
}
