import { z } from "zod";
import { SagaCompensationPolicy } from "./execution.js";

export const isolationModeSchema = z.enum(["discriminator", "dedicated-db"]);
export const planTierSchema = z.enum(["free", "pro", "enterprise"]);
export const tenantStatusSchema = z.enum(["active", "suspended"]);

export const apiKeyScopeSchema = z.enum([
  "workflows:read",
  "workflows:write",
  "workflows:publish",
  "runs:read",
  "runs:write",
  "runs:execute",
  "events:write",
  "keys:manage",
  "tenant:admin",
  "audit:read",
]);

export const retryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(10).default(3),
  baseDelayMs: z.number().int().min(10).max(60_000).default(250),
  factor: z.number().min(1).max(5).default(2),
  maxDelayMs: z.number().int().min(100).max(300_000).default(10_000),
  jitter: z.boolean().default(true),
});

export const compensationConfigSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  url: z.string().trim().url("Compensation URL must be a valid URL"),
  headers: z.record(z.string()).optional(),
  bodyTemplate: z.string().max(4000).optional(),
  timeoutMs: z.number().int().min(100).max(120_000).optional(),
  retryPolicy: retryPolicySchema.optional(),
});

export const workflowTriggerDefSchema = z.object({
  id: z.string().min(1).max(80),
  eventType: z.string().trim().min(1, "Event type is required").max(120),
  filterExpression: z.string().max(1000).optional(),
  enabled: z.boolean().default(true),
});

export const createTenantSchema = z.object({
  slug: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/, "Lowercase letters, numbers, and hyphens only"),
  name: z.string().min(2).max(80),
  isolationMode: isolationModeSchema.default("discriminator"),
  planTier: planTierSchema.default("free"),
});

export const updateTenantSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  isolationMode: isolationModeSchema.optional(),
  planTier: planTierSchema.optional(),
  status: tenantStatusSchema.optional(),
});

export const createApiKeySchema = z.object({
  name: z.string().min(2).max(80),
  scopes: z.array(apiKeyScopeSchema).min(1, "Select at least one scope"),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

export const rotateApiKeySchema = z.object({
  graceWindowSeconds: z.number().int().min(0).max(604800).optional(),
});

export const startNodeDataSchema = z.object({
  label: z.string().trim().min(1, "Start label is required").max(80),
  description: z.string().max(240).optional(),
  triggerType: z.enum(["manual", "webhook", "schedule"]),
  scheduleCron: z.string().max(80).optional(),
  webhookPath: z.string().max(120).optional(),
  triggers: z.array(workflowTriggerDefSchema).optional(),
});

export const httpTaskConfigSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: z
    .string()
    .trim()
    .url("Must be a valid URL (e.g. https://api.example.com/hook)"),
  headers: z.record(z.string()).default({}),
  bodyTemplate: z.string().max(4000).optional(),
  mode: z.enum(["sync", "async"]).optional(),
  callbackTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
});

export const transformTaskConfigSchema = z.object({
  language: z.enum(["javascript", "jsonata", "json-logic"]),
  expression: z.string().trim().min(1, "Transform expression is required").max(4000),
});

export const delayTaskConfigSchema = z.object({
  durationMs: z
    .number()
    .int("Must be a whole number")
    .min(100, "Minimum delay is 100ms")
    .max(86_400_000, "Maximum delay is 24 hours"),
  unit: z.enum(["ms", "s", "m", "h"]).optional(),
});

export const notifyTaskConfigSchema = z.object({
  channel: z.enum(["email", "slack", "webhook"]),
  recipient: z.string().trim().min(1, "Recipient is required").max(160),
  template: z.string().trim().min(1, "Message template is required").max(2000),
});

export const taskNodeDataSchema = z
  .object({
    label: z.string().trim().min(1, "Task label is required").max(80),
    description: z.string().max(240).optional(),
    taskKind: z.enum(["http", "transform", "delay", "notify"]),
    timeoutMs: z.number().int().min(100).max(600_000),
    retries: z.number().int().min(0).max(10),
    retryBackoffMs: z.number().int().min(0).max(60_000),
    retryPolicy: retryPolicySchema.optional(),
    compensateAction: z.string().max(120).optional(),
    compensation: compensationConfigSchema.optional(),
    sideEffect: z.boolean().optional(),
    config: z.record(z.unknown()),
  })
  .superRefine((val, ctx) => {
    const schema =
      val.taskKind === "http"
        ? httpTaskConfigSchema
        : val.taskKind === "transform"
          ? transformTaskConfigSchema
          : val.taskKind === "delay"
            ? delayTaskConfigSchema
            : notifyTaskConfigSchema;
    const parsed = schema.safeParse(val.config);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: issue.message,
          path: ["config", ...issue.path],
        });
      }
    }
  });

export const conditionNodeDataSchema = z.object({
  label: z.string().trim().min(1, "Condition label is required").max(80),
  description: z.string().max(240).optional(),
  expression: z.string().trim().min(1, "Condition expression is required").max(1000),
  trueLabel: z.string().max(40).optional(),
  falseLabel: z.string().max(40).optional(),
});

export const endNodeDataSchema = z.object({
  label: z.string().trim().min(1, "End label is required").max(80),
  description: z.string().max(240).optional(),
  outcome: z.enum(["success", "failure", "cancelled"]),
  returnMapping: z.string().max(1000).optional(),
});

export const flowNodeSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.enum(["start", "task", "condition", "end"]),
  position: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
  }),
  data: z.record(z.unknown()),
});

export const flowEdgeSchema = z.object({
  id: z.string().min(1).max(120),
  source: z.string().min(1).max(100),
  target: z.string().min(1).max(100),
  sourceHandle: z.string().nullable().optional(),
  targetHandle: z.string().nullable().optional(),
  label: z.string().max(60).optional(),
});

export const workflowGraphSchema = z.object({
  nodes: z.array(flowNodeSchema),
  edges: z.array(flowEdgeSchema),
});

export const createWorkflowSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  description: z.string().max(500).default(""),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
  compensationPolicy: z
    .nativeEnum(SagaCompensationPolicy)
    .default(SagaCompensationPolicy.BACKWARD_RECOVERY),
  draft: workflowGraphSchema.optional(),
});

export const updateWorkflowSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  description: z.string().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
  compensationPolicy: z.nativeEnum(SagaCompensationPolicy).optional(),
  draft: workflowGraphSchema.optional(),
});

export const publishWorkflowSchema = z.object({
  notes: z.string().max(300).default("Published from Flowcraft Studio"),
});

// ─── Week 2 Request Schemas ───
export const createRunSchema = z.object({
  workflowId: z.string().min(1),
  versionNumber: z.number().int().min(1).optional(),
  input: z.record(z.unknown()).default({}),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

export const cancelRunSchema = z.object({
  reason: z.string().max(300).optional(),
  compensate: z.boolean().default(true),
});

export const stepCallbackSchema = z.object({
  token: z.string().min(8).max(200),
  status: z.enum(["succeeded", "failed"]).default("succeeded"),
  output: z.record(z.unknown()).optional(),
  error: z.string().max(500).optional(),
});

export const ingestEventSchema = z.object({
  type: z.string().trim().min(1).max(120),
  payload: z.record(z.unknown()).default({}),
  source: z.string().trim().min(1).max(120).default("api"),
  dedupeKey: z.string().trim().min(1).max(160),
});

export const updateWorkflowTriggersSchema = z.object({
  triggers: z.array(workflowTriggerDefSchema).max(20),
});

export const chaosUpdateSchema = z.object({
  tenantId: z.string().min(1).optional(),
  preset: z
    .enum(["happy_path", "payment_fails", "shipment_timeout", "refund_fails"])
    .optional(),
  failRate: z.number().min(0).max(1).optional(),
  latencyMs: z.number().int().min(0).max(15_000).optional(),
  timeoutMs: z.number().int().min(0).max(30_000).optional(),
  failNextN: z.record(z.number().int().min(0).max(50)).optional(),
  failEndpoints: z.record(z.boolean()).optional(),
  failCompensation: z.boolean().optional(),
});

export const createDuelSchema = z.object({
  preset: z
    .enum(["happy_path", "payment_fails", "shipment_timeout", "refund_fails"])
    .default("payment_fails"),
  payload: z.record(z.unknown()).optional(),
  idempotencySeed: z.string().max(120).optional(),
});

export const benchmarkSchema = z.object({
  iterations: z.number().int().min(2).max(50).default(10),
  preset: z
    .enum(["happy_path", "payment_fails", "shipment_timeout", "refund_fails"])
    .default("happy_path"),
});
