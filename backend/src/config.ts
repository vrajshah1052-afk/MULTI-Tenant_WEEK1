import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  MONGODB_URI: z.string().default("mongodb://localhost:27017"),
  MONGODB_CONTROL_DB: z.string().default("flowcraft_control"),
  MONGODB_DEDICATED_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  MONGODB_DEDICATED_IDLE_MS: z.coerce.number().int().min(1000).default(300_000),
  MONGODB_DEDICATED_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  REDIS_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  API_KEY_HMAC_SECRET: z
    .string()
    .min(16, "API_KEY_HMAC_SECRET must be at least 16 characters")
    .default("flowcraft-dev-secret-replace-in-production-0123456789abcdef"),
  OUTBOUND_HMAC_SECRET: z
    .string()
    .min(16, "OUTBOUND_HMAC_SECRET must be at least 16 characters")
    .default("flowcraft-outbound-hmac-secret-dev-0123456789abcdef"),
  ALLOW_PRIVATE_HTTP_TARGETS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:5173,http://localhost:3000")
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  BASE_DOMAIN: z.string().default("flowcraft.local"),
  ALLOW_HEADER_TENANT_FALLBACK: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  API_KEY_GRACE_WINDOW_SECONDS: z.coerce.number().int().min(0).default(86_400),
  // Week 2 execution engine & workers
  WORKER_IN_PROCESS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(500),
  WORKER_LEASE_MS: z.coerce.number().int().min(1000).max(300_000).default(15_000),
  WORKER_HEARTBEAT_MS: z.coerce.number().int().min(500).max(60_000).default(4_000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  CHANGE_STREAMS_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  MOCK_PARTNERS_URL: z.string().default("http://localhost:4100"),
  MOCK_PARTNERS_PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  MOCK_PARTNERS_HOST: z.string().default("0.0.0.0"),
  // Week 2 showcase gating (OFF by default)
  PLATFORM_DEMO_MODE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  PLATFORM_ADMIN_TOKEN: z
    .string()
    .min(8)
    .default("flowcraft-demo-admin-token-change-me"),
  // Week 3 Task 1: Isolated Worker Thread transform sandbox
  SANDBOX_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  SANDBOX_TIMEOUT_MS: z.coerce.number().int().min(25).max(5_000).default(250),
  SANDBOX_MAX_HEAP_MB: z.coerce.number().int().min(8).max(128).default(32),
  SANDBOX_MAX_OUTPUT_BYTES: z.coerce.number().int().min(256).max(1_048_576).default(65_536),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return envSchema.parse({ ...process.env, ...overrides });
}
