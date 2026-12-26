/**
 * Week 2 execution-engine hooks.
 * Kept in @flowcraft/shared so Week 2 Saga orchestration workers,
 * backend API stubs, and frontend status badges share exact contracts.
 */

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
