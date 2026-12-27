import type { PlanTier } from "./rate-limit.js";
import type {
  CompensationConfig,
  ExecutionState,
  RetryPolicy,
  SagaCompensationPolicy,
  WorkflowTriggerDef,
} from "./execution.js";

export type IsolationMode = "discriminator" | "dedicated-db";
export type TenantStatus = "active" | "suspended";

export interface TenantDTO {
  id: string;
  slug: string;
  name: string;
  isolationMode: IsolationMode;
  planTier: PlanTier;
  status: TenantStatus;
  databaseName: string;
  createdAt: string;
  updatedAt: string;
}

export type ApiKeyScope =
  | "workflows:read"
  | "workflows:write"
  | "workflows:publish"
  | "runs:read"
  | "runs:write"
  | "runs:execute"
  | "events:write"
  | "keys:manage"
  | "tenant:admin"
  | "audit:read";

export const ALL_API_KEY_SCOPES: ApiKeyScope[] = [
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
];

export interface ApiKeyDTO {
  id: string;
  tenantId: string;
  name: string;
  prefix: string;
  last4: string;
  scopes: ApiKeyScope[];
  status: "active" | "rotating" | "revoked" | "expired";
  expiresAt: string | null;
  graceUntil: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  rotatedFromId: string | null;
}

export interface ApiKeyCreateResponse {
  key: ApiKeyDTO;
  plaintextKey: string;
}

export type FlowNodeType = "start" | "task" | "condition" | "end";
export type TaskKind = "http" | "transform" | "delay" | "notify";

export interface StartNodeData {
  label: string;
  description?: string;
  triggerType: "manual" | "webhook" | "schedule";
  scheduleCron?: string;
  webhookPath?: string;
  triggers?: WorkflowTriggerDef[];
}

export interface HttpTaskConfig {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers: Record<string, string>;
  bodyTemplate?: string;
  mode?: "sync" | "async";
  callbackTimeoutMs?: number;
}

export interface TransformTaskConfig {
  language: "javascript" | "jsonata" | "json-logic";
  expression: string;
}

export interface DelayTaskConfig {
  durationMs: number;
  unit?: "ms" | "s" | "m" | "h";
}

export interface NotifyTaskConfig {
  channel: "email" | "slack" | "webhook";
  recipient: string;
  template: string;
}

export interface TaskNodeData {
  label: string;
  description?: string;
  taskKind: TaskKind;
  timeoutMs: number;
  retries: number;
  retryBackoffMs: number;
  retryPolicy?: RetryPolicy;
  compensateAction?: string;
  compensation?: CompensationConfig;
  sideEffect?: boolean;
  config:
    | HttpTaskConfig
    | TransformTaskConfig
    | DelayTaskConfig
    | NotifyTaskConfig;
}

export interface ConditionNodeData {
  label: string;
  description?: string;
  expression: string;
  trueLabel?: string;
  falseLabel?: string;
}

export interface EndNodeData {
  label: string;
  description?: string;
  outcome: "success" | "failure" | "cancelled";
  returnMapping?: string;
}

export type FlowNodeData =
  | StartNodeData
  | TaskNodeData
  | ConditionNodeData
  | EndNodeData;

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  position: { x: number; y: number };
  data: FlowNodeData;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
}

export interface WorkflowGraphInput {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export type ValidationSeverity = "error" | "warning";

export type ValidationCode =
  | "MISSING_START"
  | "MULTIPLE_STARTS"
  | "MISSING_END"
  | "SELF_LOOP"
  | "CYCLE_DETECTED"
  | "ORPHAN_NODE"
  | "UNREACHABLE_NODE"
  | "INVALID_START_INCOMING"
  | "INVALID_END_OUTGOING"
  | "CONDITION_MISSING_TRUE"
  | "CONDITION_MISSING_FALSE"
  | "CONDITION_INVALID_HANDLE"
  | "CONDITION_DUPLICATE_BRANCH"
  | "DEAD_END_NODE"
  | "INVALID_NODE_CONFIG"
  | "UNKNOWN_EDGE_ENDPOINT"
  | "DUPLICATE_EDGE"
  | "DUPLICATE_NODE_ID"
  | "UNCOMPENSATED_SIDE_EFFECT";

export interface ValidationIssue {
  id: string;
  code: ValidationCode;
  severity: ValidationSeverity;
  message: string;
  nodeIds: string[];
  edgeIds: string[];
}

export interface ExecutionGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
  adjacency: Record<string, Array<{ target: string; edgeId: string; branch?: string }>>;
  topologicalOrder: string[];
  parallelLayers: string[][];
  entryNodeId: string;
  terminalNodeIds: string[];
  hash: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  issues: ValidationIssue[];
  cycleNodeIds: string[];
  cycleEdgeIds: string[];
  executionGraph: ExecutionGraph | null;
  stats: {
    nodeCount: number;
    edgeCount: number;
    startCount: number;
    endCount: number;
    maxDepth: number;
  };
}

export type WorkflowStatus = "draft" | "published" | "archived";

export interface WorkflowDTO {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  tags: string[];
  status: WorkflowStatus;
  graphSchemaVersion?: number;
  triggers?: WorkflowTriggerDef[];
  draft: WorkflowGraphInput;
  validationValid: boolean;
  validationErrorCount: number;
  latestVersion: number;
  latestVersionHash: string | null;
  compensationPolicy: SagaCompensationPolicy;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface WorkflowVersionDTO {
  id: string;
  tenantId: string;
  workflowId: string;
  versionNumber: number;
  graphSchemaVersion?: number;
  triggers?: WorkflowTriggerDef[];
  notes: string;
  executionGraph: ExecutionGraph;
  hash: string;
  publishedBy: string;
  createdAt: string;
}

export interface AuditLogDTO {
  id: string;
  tenantId: string;
  actor: string;
  actorType: "api_key" | "dashboard" | "system";
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  requestId: string | null;
  timestamp: string;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export interface LeakTestAssertion {
  name: string;
  mode: IsolationMode;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface LeakTestReport {
  overallPassed: boolean;
  ranAt: string;
  durationMs: number;
  assertions: LeakTestAssertion[];
}

export interface DashboardStatsDTO {
  totalWorkflows: number;
  validWorkflows: number;
  invalidWorkflows: number;
  publishedWorkflows: number;
  totalVersions: number;
  activeApiKeys: number;
  recentAuditCount: number;
  lastRunState: ExecutionState | null;
}
