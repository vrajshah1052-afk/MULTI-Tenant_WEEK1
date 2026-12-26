import { Redis } from "ioredis";
import {
  PLAN_RATE_LIMITS,
  type PlanTier,
  type RateLimitDecision,
} from "@flowcraft/shared";
import type { Logger } from "../logger.js";

/**
 * Sliding-window counter script executed atomically inside Redis.
 * Uses a sorted set storing timestamps with unique request suffixes.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
local count = redis.call('ZCARD', key)

if count < limit then
  redis.call('ZADD', key, now, member)
  redis.call('PEXPIRE', key, windowMs)
  return {1, limit - count - 1, now + windowMs}
else
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetAt = now + windowMs
  if oldest[2] then
    resetAt = tonumber(oldest[2]) + windowMs
  end
  return {0, 0, resetAt}
end
`;

export interface RateLimitMetrics {
  storeMode: "redis" | "memory";
  redisConnected: boolean;
  totalChecks: number;
  totalBlocked: number;
  fallbackActivations: number;
}

/**
 * Pure sliding-window in-memory store used as fallback when Redis is unavailable
 * and directly unit-tested for sliding window math.
 */
export class InMemorySlidingWindowStore {
  private readonly buckets = new Map<string, number[]>();

  consume(
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number = Date.now()
  ): { allowed: boolean; remaining: number; resetAtMs: number } {
    const cutoff = nowMs - windowMs;
    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length < limit) {
      active.push(nowMs);
      this.buckets.set(key, active);
      return {
        allowed: true,
        remaining: Math.max(0, limit - active.length),
        resetAtMs: (active[0] ?? nowMs) + windowMs,
      };
    }

    this.buckets.set(key, active);
    const oldest = active[0] ?? nowMs;
    return {
      allowed: false,
      remaining: 0,
      resetAtMs: oldest + windowMs,
    };
  }

  inspect(
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number = Date.now()
  ): { used: number; remaining: number; resetAtMs: number } {
    const cutoff = nowMs - windowMs;
    const active = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    this.buckets.set(key, active);
    return {
      used: active.length,
      remaining: Math.max(0, limit - active.length),
      resetAtMs: (active[0] ?? nowMs) + windowMs,
    };
  }

  reset(prefix?: string): void {
    if (!prefix) {
      this.buckets.clear();
      return;
    }
    for (const k of this.buckets.keys()) {
      if (k.startsWith(prefix)) this.buckets.delete(k);
    }
  }
}

export class RateLimiterService {
  private redis: Redis | null = null;
  private redisReady = false;
  private readonly memory = new InMemorySlidingWindowStore();
  private readonly logger: Logger;
  private readonly redisEnabled: boolean;
  private totalChecks = 0;
  private totalBlocked = 0;
  private fallbackActivations = 0;
  private seq = 0;

  constructor(options: {
    redisUrl: string;
    redisEnabled: boolean;
    logger: Logger;
  }) {
    this.logger = options.logger;
    this.redisEnabled = options.redisEnabled;

    if (options.redisEnabled) {
      this.initRedis(options.redisUrl);
    }
  }

  private initRedis(url: string): void {
    try {
      const client = new Redis(url, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy: (times) => (times > 5 ? null : Math.min(times * 500, 3000)),
      });

      client.on("ready", () => {
        this.redisReady = true;
        this.logger.info("Redis rate-limit store connected");
      });

      client.on("error", (err) => {
        if (this.redisReady) {
          this.logger.warn(
            { err: err.message },
            "Redis unavailable — falling back to in-memory rate limiter"
          );
          this.fallbackActivations++;
        }
        this.redisReady = false;
      });

      client.on("close", () => {
        this.redisReady = false;
      });

      this.redis = client;
      client.connect().catch(() => {
        this.redisReady = false;
        this.fallbackActivations++;
        this.logger.warn("Redis unreachable at startup — using in-memory fallback");
      });
    } catch {
      this.redisReady = false;
      this.fallbackActivations++;
    }
  }

  private async checkSingle(
    bucketKey: string,
    limit: number,
    windowSeconds: number,
    scope: "tenant" | "key"
  ): Promise<RateLimitDecision> {
    const windowMs = windowSeconds * 1000;
    const nowMs = Date.now();
    this.seq++;

    if (this.redis && this.redisReady) {
      try {
        const result = (await this.redis.eval(
          SLIDING_WINDOW_LUA,
          1,
          `fc:rl:${bucketKey}`,
          nowMs,
          windowMs,
          limit,
          `${nowMs}-${this.seq}`
        )) as [number, number, number];

        const allowed = result[0] === 1;
        const remaining = Math.max(0, result[1]);
        const resetAtMs = Number(result[2]);
        return {
          allowed,
          limit,
          remaining,
          resetAtUnix: Math.ceil(resetAtMs / 1000),
          retryAfterSeconds: allowed
            ? 0
            : Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
          scope,
          store: "redis",
        };
      } catch {
        this.redisReady = false;
        this.fallbackActivations++;
      }
    }

    const res = this.memory.consume(bucketKey, limit, windowMs, nowMs);
    return {
      allowed: res.allowed,
      limit,
      remaining: res.remaining,
      resetAtUnix: Math.ceil(res.resetAtMs / 1000),
      retryAfterSeconds: res.allowed
        ? 0
        : Math.max(1, Math.ceil((res.resetAtMs - nowMs) / 1000)),
      scope,
      store: "memory",
    };
  }

  async check(params: {
    tenantId: string;
    planTier: PlanTier;
    apiKeyId?: string | null;
    overrideLimit?: number;
    overrideWindowSeconds?: number;
    bucketSuffix?: string;
  }): Promise<RateLimitDecision> {
    this.totalChecks++;
    const plan = PLAN_RATE_LIMITS[params.planTier] ?? PLAN_RATE_LIMITS.free;
    const windowSeconds = params.overrideWindowSeconds ?? plan.windowSeconds;
    const suffix = params.bucketSuffix ? `:${params.bucketSuffix}` : "";

    const tenantLimit = params.overrideLimit ?? plan.tenantRequestsPerWindow;
    const tenantDecision = await this.checkSingle(
      `tenant:${params.tenantId}${suffix}`,
      tenantLimit,
      windowSeconds,
      "tenant"
    );
    if (!tenantDecision.allowed) {
      this.totalBlocked++;
      return tenantDecision;
    }

    if (params.apiKeyId) {
      const keyLimit = params.overrideLimit
        ? Math.min(params.overrideLimit, plan.keyRequestsPerWindow)
        : plan.keyRequestsPerWindow;
      const keyDecision = await this.checkSingle(
        `key:${params.apiKeyId}${suffix}`,
        keyLimit,
        windowSeconds,
        "key"
      );
      if (!keyDecision.allowed) {
        this.totalBlocked++;
        return keyDecision;
      }
      // Return tighter remaining balance so headers accurately reflect imminent limit
      return keyDecision.remaining < tenantDecision.remaining
        ? keyDecision
        : tenantDecision;
    }

    return tenantDecision;
  }

  resetTenant(tenantId: string): void {
    this.memory.reset(`tenant:${tenantId}`);
  }

  getMetrics(): RateLimitMetrics {
    return {
      storeMode: this.redisEnabled && this.redisReady ? "redis" : "memory",
      redisConnected: this.redisReady,
      totalChecks: this.totalChecks,
      totalBlocked: this.totalBlocked,
      fallbackActivations: this.fallbackActivations,
    };
  }

  async close(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
      this.redis = null;
      this.redisReady = false;
    }
  }
}
