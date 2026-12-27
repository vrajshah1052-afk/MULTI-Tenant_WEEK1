/**
 * Week 2 + Week 1 backward-compatible execution contracts and declarative state machines.
 * Single source of truth consumed by backend transition engine, workers, tests, and frontend replay UI.
 */

export const GRAPH_SCHEMA_VERSION = 2;

// ─── Week 1 backward-compatible enums (kept verbatim for regression safety) ───
export enum ExecutionState {
  PENDING = "PENDING",
  RUNNING = "RUNNING",
  WAITING = "WAITING",
  PAUSED = "PAUSED",
  COMPLETED = "COMPLETED",
  FAILED = "FAILED",
  COMPENSATING = "COMPENSATING",
  COMPENSATED = "COMPENSATED",
  CANCELLED = "CANCELLED",
  TIMED_OUT = "TIMED_OUT",
}

export enum StepState {
  QUEUED = "QUEUED",
  RUNNING = "RUNNING",
  SUCCEEDED = "SUCCEEDED",
  FAILED = "FAILED",
  RETRYING = "RETRYING",
  SKIPPED = "SKIPPED",
  COMPENSATION_PENDING = "COMPENSATION_PENDING",
  COMPENSATED = "COMPENSATED",
}

export enum SagaCompensationPolicy {
  NONE = "NONE",
  BACKWARD_RECOVERY = "BACKWARD_RECOVERY",
  FORWARD_RETRY = "FORWARD_RETRY",
  MANUAL_INTERVENTION = "MANUAL_INTERVENTION",
}

// ─── Week 2 Declarative Run & Step State Machines ───
export const RUN_STATUSES = [
  "PENDING",
  "RUNNING",
  "WAITING",
  "COMPLETED",
  "FAILED",
  "COMPENSATING",
  "COMPENSATED",
  "COMPENSATION_FAILED",
  "CANCELLED",
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  "COMPLETED",
  "COMPENSATED",
  "COMPENSATION_FAILED",
  "CANCELLED",
]);

export const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  PENDING: ["RUNNING", "CANCELLED"],
  RUNNING: ["WAITING", "COMPLETED", "FAILED", "COMPENSATING", "CANCELLED"],
  WAITING: ["RUNNING", "FAILED", "COMPENSATING", "CANCELLED"],
  FAILED: ["COMPENSATING"],
  COMPENSATING: ["COMPENSATED", "COMPENSATION_FAILED"],
  COMPLETED: [],
  COMPENSATED: [],
  COMPENSATION_FAILED: [],
  CANCELLED: [],
};

export const STEP_STATUSES = [
  "PENDING",
  "SCHEDULED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "RETRYING",
  "SKIPPED",
  "COMPENSATING",
  "COMPENSATED",
  "COMPENSATION_FAILED",
] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

export const TERMINAL_STEP_STATUSES: ReadonlySet<StepStatus> = new Set([
  "FAILED",
  "SKIPPED",
  "COMPENSATED",
  "COMPENSATION_FAILED",
]);

export const STEP_TRANSITIONS: Record<StepStatus, readonly StepStatus[]> = {
  PENDING: ["SCHEDULED", "RUNNING", "SKIPPED"],
  SCHEDULED: ["RUNNING", "FAILED", "SKIPPED"],
  RUNNING: ["SUCCEEDED", "FAILED", "RETRYING", "SCHEDULED"],
  RETRYING: ["SCHEDULED", "RUNNING", "FAILED"],
  SUCCEEDED: ["COMPENSATING"],
  COMPENSATING: ["COMPENSATED", "COMPENSATION_FAILED"],
  FAILED: [],
  SKIPPED: [],
  COMPENSATED: [],
  COMPENSATION_FAILED: [],
};

export function isLegalRunTransition(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isLegalStepTransition(from: StepStatus, to: StepStatus): boolean {
  return STEP_TRANSITIONS[from]?.includes(to) ?? false;
}

export class IllegalTransitionError extends Error {
  public readonly machine: "run" | "step";
  public readonly from: string;
  public readonly to: string;
  public readonly entityId: string;

  constructor(
    machine: "run" | "step",
    entityId: string,
    from: string,
    to: string
  ) {
    super(
      `Illegal ${machine} state transition for "${entityId}": ${from} → ${to}`
    );
    this.name = "IllegalTransitionError";
    this.machine = machine;
    this.entityId = entityId;
    this.from = from;
    this.to = to;
  }
}

// ─── Retry Policy & Backoff Math (pure, shared, unit-tested) ───
export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  factor: number;
  maxDelayMs: number;
  jitter: boolean;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 250,
  factor: 2,
  maxDelayMs: 10_000,
  jitter: true,
};

/**
 * Computes exponential backoff delay with optional full jitter.
 * Deterministic when `randomFn` is provided (for property & unit tests).
 */
export function computeBackoffDelayMs(
  attempt: number,
  policy: Partial<RetryPolicy> = {},
  randomFn: () => number = Math.random
): number {
  const base = Math.max(10, policy.baseDelayMs ?? DEFAULT_RETRY_POLICY.baseDelayMs);
  const factor = Math.max(1, policy.factor ?? DEFAULT_RETRY_POLICY.factor);
  const maxDelay = Math.max(base, policy.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs);
  const jitter = policy.jitter ?? DEFAULT_RETRY_POLICY.jitter;

  const exp = Math.min(maxDelay, base * Math.pow(factor, Math.max(0, attempt - 1)));
  if (!jitter) return Math.round(exp);
  // Bounded full-jitter in [exp * 0.5, exp] to avoid thundering herds without collapsing to 0ms
  const r = Math.max(0, Math.min(1, randomFn()));
  return Math.round(exp * (0.5 + 0.5 * r));
}

// ─── Week 2 DTOs ───
export interface RunTriggerMeta {
  type: "manual" | "event" | "schedule" | "showcase";
  eventId?: string | null;
  eventType?: string | null;
  apiKeyId?: string | null;
}

export interface RunLease {
  workerId: string;
  expiresAt: string;
}

export interface CompensationConfig {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  bodyTemplate?: string;
  timeoutMs?: number;
  retryPolicy?: RetryPolicy;
}

export interface WorkflowTriggerDef {
  id: string;
  eventType: string;
  filterExpression?: string;
  enabled: boolean;
}

export interface WorkflowRunDTO {
  id: string;
  tenantId: string;
  workflowId: string;
  workflowName: string;
  versionId: string;
  versionNumber: number;
  graphHash: string;
  status: RunStatus;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  context: Record<string, unknown>;
  trigger: RunTriggerMeta;
  version: number;
  lease: RunLease | null;
  idempotencyKey: string | null;
  cancelRequested: boolean;
  requiresManualIntervention: boolean;
  error: string | null;
  compensationPolicy: SagaCompensationPolicy;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  updatedAt: string;
}

export interface StepCompensationState {
  status: "NONE" | "PENDING" | "COMPENSATING" | "COMPENSATED" | "COMPENSATION_FAILED";
  attempts: number;
  error: string | null;
  output: Record<string, unknown> | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface StepRunDTO {
  id: string;
  tenantId: string;
  runId: string;
  nodeId: string;
  label: string;
  type: "start" | "task" | "condition" | "end";
  taskKind?: "http" | "transform" | "delay" | "notify";
  status: StepStatus;
  attempt: number;
  maxAttempts: number;
  input: Record<string, unknown> | null;
  output: Record<string, unknown> | null;
  redactedHeaders: Record<string, string> | null;
  error: string | null;
  startedAt: string | null;
  endedAt: string | null;
  nextAttemptAt: string | null;
  idempotencyKey: string;
  callbackTokenHash: string | null;
  callbackDeadlineAt: string | null;
  compensation: StepCompensationState;
  completionSeq: number | null;
}

export interface RunEventDTO {
  id: string;
  tenantId: string;
  runId: string;
  seq: number;
  entity: "run" | "step" | "system";
  nodeId: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  type: string;
  message: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface TriggerEventDTO {
  id: string;
  tenantId: string;
  type: string;
  payload: Record<string, unknown>;
  source: string;
  dedupeKey: string;
  createdAt: string;
}

export interface WorkflowRunStub {
  runId: string;
  tenantId: string;
  workflowId: string;
  versionNumber: number;
  executionGraphHash: string;
  state: ExecutionState;
  compensationPolicy: SagaCompensationPolicy;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  startedAt: string;
  finishedAt?: string;
  steps: Array<{
    nodeId: string;
    state: StepState;
    attempt: number;
    startedAt?: string;
    finishedAt?: string;
  }>;
}

// ─── Week 2 Chaos & Showcase DTOs ───
export type ChaosPreset =
  | "happy_path"
  | "payment_fails"
  | "shipment_timeout"
  | "refund_fails";

export interface PartnerChaosConfig {
  tenantId: string;
  failRate: number;
  latencyMs: number;
  timeoutMs: number;
  failNextN: Record<string, number>;
  failEndpoints: Record<string, boolean>;
  failCompensation: boolean;
  updatedAt: string;
}

export interface DuelTenantSide {
  tenantId: string;
  slug: string;
  isolationMode: "discriminator" | "dedicated-db";
  databaseName: string;
  runId: string;
  workflowId: string;
  graphHash: string;
  status: RunStatus;
  durationMs: number | null;
  steps: StepRunDTO[];
  events: RunEventDTO[];
  compensationOrder: string[];
  normalizedSteps: Array<{
    nodeId: string;
    status: StepStatus;
    compensationStatus: StepCompensationState["status"];
  }>;
}

export interface DuelSummaryDTO {
  duelId: string;
  preset: ChaosPreset;
  payload: Record<string, unknown>;
  createdAt: string;
  completed: boolean;
  left: DuelTenantSide;
  right: DuelTenantSide;
  verdict: {
    outcomesIdentical: boolean;
    compensationOrderIdentical: boolean;
    graphHashIdentical: boolean;
    dataPhysicallyIsolated: boolean | null;
    attacksBlocked: { blocked: number; total: number } | null;
  };
}

export interface StorageProofDTO {
  duelId: string;
  checkedAt: string;
  shared: {
    databaseName: string;
    collections: Array<{ name: string; tenantDocCount: number; foreignDocCount: number; indexes: string[] }>;
    changeStreamNsDb: string;
    foreignLeakFound: boolean;
  };
  dedicated: {
    databaseName: string;
    collections: Array<{ name: string; tenantDocCount: number; foreignDocCount: number; indexes: string[] }>;
    changeStreamNsDb: string;
    foreignLeakFound: boolean;
  };
  physicallyIsolated: boolean;
}

export interface AttackProbeItem {
  direction: "shared_to_dedicated" | "dedicated_to_shared";
  action: "read_run" | "write_step" | "cancel_run" | "subscribe_stream";
  targetRunId: string;
  blocked: boolean;
  statusCode: number;
  blockedBy: string;
  detail: string;
}

export interface AttackProbeReportDTO {
  duelId: string;
  ranAt: string;
  blocked: number;
  total: number;
  allBlocked: boolean;
  attempts: AttackProbeItem[];
}

export interface BenchmarkReportDTO {
  iterations: number;
  ranAt: string;
  metrics: {
    discriminator: {
      eventToPendingP50Ms: number;
      eventToPendingP95Ms: number;
      pendingToRunningP50Ms: number;
      pendingToRunningP95Ms: number;
      totalDurationP50Ms: number;
      totalDurationP95Ms: number;
      avgQueryOverheadMs: number;
    };
    dedicatedDb: {
      eventToPendingP50Ms: number;
      eventToPendingP95Ms: number;
      pendingToRunningP50Ms: number;
      pendingToRunningP95Ms: number;
      totalDurationP50Ms: number;
      totalDurationP95Ms: number;
      avgQueryOverheadMs: number;
    };
  };
  tradeOffNote: string;
}

// ─── Week 3 Hooks (interfaces prepared cleanly) ───
export interface DeadLetterEntryStub {
  id: string;
  tenantId: string;
  runId: string;
  nodeId: string;
  reason: string;
  payload: Record<string, unknown>;
  createdAt: string;
  resolvedAt: string | null;
}

export interface RunStreamGateway {
  publish(tenantId: string, runId: string, event: RunEventDTO): void;
  subscribe(
    tenantId: string,
    runId: string,
    onEvent: (event: RunEventDTO) => void
  ): () => void;
}
