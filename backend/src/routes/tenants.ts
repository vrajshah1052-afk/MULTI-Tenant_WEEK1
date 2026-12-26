import { Router } from "express";
import { createTenantSchema, updateTenantSchema } from "@flowcraft/shared";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";
import type { TenantRepository } from "../repositories/tenantRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import type { RateLimiterService } from "../security/rateLimiter.js";
import { validateBody } from "../middleware/validate.js";
import { runCrossTenantLeakSuite } from "../services/leakTestRunner.js";
import { AppError } from "../errors.js";

export function createTenantsRouter(deps: {
  tenantRepo: TenantRepository;
  strategies: TenantStrategyRegistry;
  auditRepo: AuditRepository;
  rateLimiter: RateLimiterService;
}) {
  const router = Router();

  router.get("/", async (_req, res, next) => {
    try {
      const tenants = await deps.tenantRepo.list();
      res.json({ tenants });
    } catch (err) {
      next(err);
    }
  });

  router.get("/diagnostics", async (_req, res, next) => {
    try {
      const [discriminator, dedicatedDb, tenants] = await Promise.all([
        deps.strategies.discriminator.diagnostics(),
        deps.strategies.dedicatedDb.diagnostics(),
        deps.tenantRepo.list(),
      ]);
      res.json({
        totalTenants: tenants.length,
        byMode: {
          discriminator: tenants.filter((t) => t.isolationMode === "discriminator").length,
          dedicatedDb: tenants.filter((t) => t.isolationMode === "dedicated-db").length,
        },
        strategies: {
          discriminator,
          dedicatedDb,
        },
        rateLimiter: deps.rateLimiter.getMetrics(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/leak-test", async (_req, res, next) => {
    try {
      const report = await runCrossTenantLeakSuite(deps.strategies);
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const tenant = await deps.tenantRepo.findByIdOrSlug(req.params.id);
      if (!tenant) {
        throw new AppError(404, "TENANT_NOT_FOUND", "Tenant not found.");
      }
      res.json({ tenant });
    } catch (err) {
      next(err);
    }
  });

  router.post("/", validateBody(createTenantSchema), async (req, res, next) => {
    try {
      const tenant = await deps.tenantRepo.create(req.body);
      await deps.auditRepo.record(tenant, {
        actor: "dashboard-user",
        actorType: "dashboard",
        action: "tenant.created",
        resourceType: "tenant",
        resourceId: tenant.id,
        metadata: {
          isolationMode: tenant.isolationMode,
          planTier: tenant.planTier,
        },
        requestId: req.requestId,
      });
      res.status(201).json({ tenant });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id", validateBody(updateTenantSchema), async (req, res, next) => {
    try {
      const tenant = await deps.tenantRepo.update(req.params.id, req.body);
      await deps.auditRepo.record(tenant, {
        actor: "dashboard-user",
        actorType: "dashboard",
        action: "tenant.updated",
        resourceType: "tenant",
        resourceId: tenant.id,
        metadata: req.body as Record<string, unknown>,
        requestId: req.requestId,
      });
      res.json({ tenant });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
