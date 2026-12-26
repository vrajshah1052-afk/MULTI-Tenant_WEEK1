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
