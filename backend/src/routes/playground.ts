import { Router } from "express";
import { PLAN_RATE_LIMITS } from "@flowcraft/shared";
import type { RateLimiterService } from "../security/rateLimiter.js";
import { createRateLimitMiddleware } from "../middleware/rateLimit.js";

export function createPlaygroundRouter(rateLimiter: RateLimiterService) {
  const router = Router();

  router.get("/ping", createRateLimitMiddleware(rateLimiter), (req, res) => {
    res.json({
      ok: true,
      tenantId: req.tenant!.id,
      tenantSlug: req.tenant!.slug,
      planTier: req.tenant!.planTier,
      isolationMode: req.tenant!.isolationMode,
      resolvedVia: req.tenantResolvedVia,
      apiKeyPrefix: req.apiKey?.prefix ?? null,
      timestamp: new Date().toISOString(),
    });
  });

  router.get("/status", (req, res) => {
    const plan = PLAN_RATE_LIMITS[req.tenant!.planTier] ?? PLAN_RATE_LIMITS.free;
    res.json({
      tenant: req.tenant,
      plan,
      metrics: rateLimiter.getMetrics(),
    });
  });

  router.post("/reset", (req, res) => {
    rateLimiter.resetTenant(req.tenant!.id);
    res.json({ reset: true, tenantId: req.tenant!.id });
  });

  return router;
}
