import { Router } from "express";
import type { DatabaseHandle } from "../db/connection.js";
import type { RateLimiterService } from "../security/rateLimiter.js";

export function createHealthRouter(
  db: DatabaseHandle,
  rateLimiter: RateLimiterService
) {
  const router = Router();

  router.get("/", async (_req, res) => {
    const mongoOk = await db.healthCheck();
    const dedicatedHealth = await db.poolManager.healthCheck();
    const rlMetrics = rateLimiter.getMetrics();
    res.status(mongoOk ? 200 : 503).json({
      status: mongoOk ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      services: {
        mongodb: mongoOk ? "up" : "down",
        dedicatedPools: dedicatedHealth,
        rateLimitStore: rlMetrics.storeMode,
        redisConnected: rlMetrics.redisConnected,
      },
    });
  });

  return router;
}
