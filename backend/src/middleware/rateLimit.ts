import type { NextFunction, Request, Response } from "express";
import type { RateLimiterService } from "../security/rateLimiter.js";
import { AppError } from "../errors.js";

export function createRateLimitMiddleware(
  limiter: RateLimiterService,
  options?: {
    overrideLimit?: number;
    overrideWindowSeconds?: number;
    bucketSuffix?: string;
  }
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.tenant) {
      next();
      return;
    }
    try {
      const decision = await limiter.check({
        tenantId: req.tenant.id,
        planTier: req.tenant.planTier,
        apiKeyId: req.apiKey?.id ?? null,
        overrideLimit: options?.overrideLimit,
        overrideWindowSeconds: options?.overrideWindowSeconds,
        bucketSuffix: options?.bucketSuffix,
      });

      res.setHeader("X-RateLimit-Limit", String(decision.limit));
      res.setHeader("X-RateLimit-Remaining", String(decision.remaining));
      res.setHeader("X-RateLimit-Reset", String(decision.resetAtUnix));
      res.setHeader("X-RateLimit-Scope", decision.scope);
      res.setHeader("X-RateLimit-Store", decision.store);

      if (!decision.allowed) {
        res.setHeader("Retry-After", String(decision.retryAfterSeconds));
        next(
          new AppError(
            429,
            "RATE_LIMIT_EXCEEDED",
            `Rate limit exceeded for ${decision.scope}. Retry after ${decision.retryAfterSeconds}s.`,
            {
              limit: decision.limit,
              remaining: 0,
              resetAtUnix: decision.resetAtUnix,
              retryAfterSeconds: decision.retryAfterSeconds,
              scope: decision.scope,
              store: decision.store,
            }
          )
        );
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
