export type PlanTier = "free" | "pro" | "enterprise";

export interface PlanRateLimitConfig {
  tier: PlanTier;
  label: string;
  tenantRequestsPerWindow: number;
  keyRequestsPerWindow: number;
  windowSeconds: number;
  burstCapacity: number;
  maxWorkflows: number;
  maxApiKeys: number;
  // Week 2 execution limits
  maxConcurrentRuns: number;
  maxPayloadBytes: number;
  maxStepsPerRun: number;
}

export const PLAN_RATE_LIMITS: Record<PlanTier, PlanRateLimitConfig> = {
  free: {
    tier: "free",
    label: "Free",
    tenantRequestsPerWindow: 30,
    keyRequestsPerWindow: 20,
    windowSeconds: 60,
    burstCapacity: 10,
    maxWorkflows: 10,
    maxApiKeys: 5,
    maxConcurrentRuns: 5,
    maxPayloadBytes: 64 * 1024,
    maxStepsPerRun: 25,
  },
  pro: {
    tier: "pro",
    label: "Pro",
    tenantRequestsPerWindow: 120,
    keyRequestsPerWindow: 80,
    windowSeconds: 60,
    burstCapacity: 40,
    maxWorkflows: 100,
    maxApiKeys: 25,
    maxConcurrentRuns: 25,
    maxPayloadBytes: 512 * 1024,
    maxStepsPerRun: 100,
  },
  enterprise: {
    tier: "enterprise",
    label: "Enterprise",
    tenantRequestsPerWindow: 600,
    keyRequestsPerWindow: 400,
    windowSeconds: 60,
    burstCapacity: 150,
    maxWorkflows: 1000,
    maxApiKeys: 100,
    maxConcurrentRuns: 200,
    maxPayloadBytes: 2 * 1024 * 1024,
    maxStepsPerRun: 500,
  },
};

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtUnix: number;
  retryAfterSeconds: number;
  scope: "tenant" | "key";
  store: "redis" | "memory";
}
