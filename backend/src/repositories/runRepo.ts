import crypto from "node:crypto";
import {
  PLAN_RATE_LIMITS,
  SagaCompensationPolicy,
  type DeadLetterEntryStub,
  type ExecutionGraph,
  type RunEventDTO,
  type RunStatus,
  type RunTriggerMeta,
  type StepRunDTO,
  type TenantDTO,
  type TriggerEventDTO,
  type WorkflowRunDTO,
} from "@flowcraft/shared";
import type { TenantScopedDoc } from "../db/guardedCollection.js";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";
import { AppError } from "../errors.js";
import type {
  RunEventDoc,
  StateMachineEngine,
  StepRunDoc,
  WorkflowRunDoc,
} from "../engine/stateMachine.js";
import type { EngineMetrics } from "../engine/metrics.js";

interface TriggerEventDoc extends TriggerEventDTO, TenantScopedDoc {}
interface DeadLetterDoc extends DeadLetterEntryStub, TenantScopedDoc {}

export class RunRepository {
  private readonly strategies: TenantStrategyRegistry;
  private readonly stateMachine: StateMachineEngine;
  private readonly metrics: EngineMetrics;

  constructor(
    strategies: TenantStrategyRegistry,
    stateMachine: StateMachineEngine,
    metrics: EngineMetrics
  ) {
    this.strategies = strategies;
    this.stateMachine = stateMachine;
    this.metrics = metrics;
  }

  private async runsCol(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<WorkflowRunDoc>(tenant, "workflow_runs");
  }

  private async stepsCol(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<StepRunDoc>(tenant, "step_runs");
  }

  private async eventsCol(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<RunEventDoc>(tenant, "run_events");
  }

  private async triggerEventsCol(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<TriggerEventDoc>(tenant, "trigger_events");
  }

  private async dlqCol(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<DeadLetterDoc>(tenant, "dead_letter_queue");
  }

  async createRun(params: {
    tenant: TenantDTO;
    workflowId: string;
    workflowName: string;
    versionId: string;
    versionNumber: number;
    graph: ExecutionGraph;
    compensationPolicy: SagaCompensationPolicy;
    input: Record<string, unknown>;
    trigger: RunTriggerMeta;
    idempotencyKey?: string | null;
    skipPlanConcurrencyCheck?: boolean;
  }): Promise<{ run: WorkflowRunDTO; deduplicated: boolean }> {
    const plan = PLAN_RATE_LIMITS[params.tenant.planTier] ?? PLAN_RATE_LIMITS.free;

    // Enforce per-plan payload size & step count limits
    const payloadBytes = Buffer.byteLength(JSON.stringify(params.input ?? {}), "utf8");
    if (payloadBytes > plan.maxPayloadBytes) {
      throw new AppError(
        413,
        "PAYLOAD_TOO_LARGE",
        `Run payload (${payloadBytes} bytes) exceeds ${plan.label} plan limit (${plan.maxPayloadBytes} bytes).`
      );
    }
    if (params.graph.nodes.length > plan.maxStepsPerRun) {
      throw new AppError(
        422,
        "TOO_MANY_STEPS",
        `Workflow has ${params.graph.nodes.length} steps, exceeding ${plan.label} plan limit (${plan.maxStepsPerRun}).`
      );
    }

    const runsCol = await this.runsCol(params.tenant);

    // Check existing idempotencyKey or trigger.eventId before creating
    if (params.idempotencyKey) {
      const existing = await runsCol.findOne({
        workflowId: params.workflowId,
        idempotencyKey: params.idempotencyKey,
      });
      if (existing) {
        const { _id: _, ...dto } = existing;
        return { run: dto, deduplicated: true };
      }
    }
    if (params.trigger.eventId) {
      const existing = await runsCol.findOne({
        workflowId: params.workflowId,
        "trigger.eventId": params.trigger.eventId,
      });
      if (existing) {
        const { _id: _, ...dto } = existing;
        return { run: dto, deduplicated: true };
      }
    }

    if (!params.skipPlanConcurrencyCheck) {
      const activeCount = await runsCol.countDocuments({
        status: { $in: ["PENDING", "RUNNING", "WAITING", "COMPENSATING"] },
      });
      if (activeCount >= plan.maxConcurrentRuns) {
        throw new AppError(
          429,
          "CONCURRENT_RUN_LIMIT",
          `Active run limit (${plan.maxConcurrentRuns}) reached for ${plan.label} plan.`
        );
      }
    }

    const now = new Date().toISOString();
    const runId = `run_${crypto.randomBytes(6).toString("hex")}`;
    const doc: WorkflowRunDoc = {
      id: runId,
      tenantId: params.tenant.id,
      workflowId: params.workflowId,
      workflowName: params.workflowName,
      versionId: params.versionId,
      versionNumber: params.versionNumber,
      graphHash: params.graph.hash,
      status: "PENDING",
      input: params.input ?? {},
      output: null,
      context: {},
      trigger: params.trigger,
      version: 1,
      lease: null,
      idempotencyKey: params.idempotencyKey ?? null,
      cancelRequested: false,
      requiresManualIntervention: false,
      error: null,
      compensationPolicy: params.compensationPolicy,
      createdAt: now,
      startedAt: null,
      endedAt: null,
      updatedAt: now,
    };

    try {
      const qStart = performance.now();
      await runsCol.insertOne(doc);
      const qMs = performance.now() - qStart;
      if (params.tenant.isolationMode === "dedicated-db") {
        this.metrics.dedicatedQueryMs.push(qMs);
      } else {
        this.metrics.discriminatorQueryMs.push(qMs);
      }
    } catch (err: unknown) {
      const code = (err as { code?: number })?.code;
      if (code === 11000) {
        const dup = params.idempotencyKey
          ? await runsCol.findOne({
              workflowId: params.workflowId,
              idempotencyKey: params.idempotencyKey,
            })
          : params.trigger.eventId
            ? await runsCol.findOne({
                workflowId: params.workflowId,
                "trigger.eventId": params.trigger.eventId,
              })
            : null;
        if (dup) {
          const { _id: _, ...dto } = dup;
          return { run: dto, deduplicated: true };
        }
      }
      throw err;
    }

    // Initialize step_runs records for every node in the ExecutionGraph
    const stepsCol = await this.stepsCol(params.tenant);
    const stepDocs: StepRunDoc[] = params.graph.nodes.map((node) => {
      const d = node.data as {
        label?: string;
        taskKind?: "http" | "transform" | "delay" | "notify";
        retries?: number;
        retryPolicy?: { maxAttempts?: number };
        compensation?: unknown;
        compensateAction?: string;
      };
      const maxAttempts =
        node.type === "task"
          ? Math.max(1, d.retryPolicy?.maxAttempts ?? (d.retries ?? 0) + 1)
          : 1;
      const hasComp =
        node.type === "task" && Boolean(d.compensation || d.compensateAction);
      return {
        id: `stp_${crypto.randomBytes(6).toString("hex")}`,
        tenantId: params.tenant.id,
        runId,
        nodeId: node.id,
        label: d.label || node.id,
        type: node.type,
        taskKind: d.taskKind,
        status: "PENDING",
        attempt: 0,
        maxAttempts,
        input: null,
        output: null,
        redactedHeaders: null,
        error: null,
        startedAt: null,
        endedAt: null,
        nextAttemptAt: null,
        idempotencyKey: `${params.tenant.id}:${runId}:${node.id}`,
        callbackTokenHash: null,
        callbackDeadlineAt: null,
        compensation: {
          status: hasComp ? "PENDING" : "NONE",
          attempts: 0,
          error: null,
          output: null,
          startedAt: null,
          endedAt: null,
        },
        completionSeq: null,
      };
    });
    if (stepDocs.length > 0) {
      await stepsCol.insertMany(stepDocs);
    }

    await this.stateMachine.appendSystemEvent(params.tenant, runId, {
      type: "run.created",
      message: `Run created via ${params.trigger.type} trigger (v${params.versionNumber})`,
      payload: {
        graphHash: params.graph.hash,
        trigger: params.trigger,
      },
    });

    this.metrics.totalRunsStarted++;
    return { run: doc, deduplicated: false };
  }

  async listRuns(
    tenant: TenantDTO,
    filters: {
      status?: RunStatus;
      workflowId?: string;
      triggerType?: string;
      search?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<{ runs: WorkflowRunDTO[]; total: number }> {
    const col = await this.runsCol(tenant);
    const query: Record<string, unknown> = {
      id: { $exists: true },
    };
    if (filters.status) query.status = filters.status;
    if (filters.workflowId) query.workflowId = filters.workflowId;
    if (filters.triggerType) query["trigger.type"] = filters.triggerType;
    if (filters.search?.trim()) {
      const rx = { $regex: filters.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
      query.$or = [{ id: rx }, { workflowName: rx }, { idempotencyKey: rx }];
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const skip = Math.max(filters.offset ?? 0, 0);

    const qStart = performance.now();
    const [docs, total] = await Promise.all([
      col.find(query as Partial<WorkflowRunDoc>, {
        sort: { createdAt: -1 },
        limit,
        skip,
      }),
      col.countDocuments(query as Partial<WorkflowRunDoc>),
    ]);
    const qMs = performance.now() - qStart;
    if (tenant.isolationMode === "dedicated-db") {
      this.metrics.dedicatedQueryMs.push(qMs);
    } else {
      this.metrics.discriminatorQueryMs.push(qMs);
    }

    return {
      runs: docs.map(({ _id: _, ...rest }) => rest),
      total,
    };
  }

  async getRunById(tenant: TenantDTO, runId: string): Promise<WorkflowRunDTO | null> {
    const col = await this.runsCol(tenant);
    const qStart = performance.now();
    const doc = await col.findOne({ id: runId });
    const qMs = performance.now() - qStart;
    if (tenant.isolationMode === "dedicated-db") {
      this.metrics.dedicatedQueryMs.push(qMs);
    } else {
      this.metrics.discriminatorQueryMs.push(qMs);
    }
    if (!doc) return null;
    const { _id: _, ...rest } = doc;
    return rest;
  }

  async getSteps(tenant: TenantDTO, runId: string): Promise<StepRunDTO[]> {
    const col = await this.stepsCol(tenant);
    const docs = await col.find({ runId });
    return docs.map(({ _id: _, ...rest }) => rest);
  }

  async getStep(
    tenant: TenantDTO,
    runId: string,
    nodeId: string
  ): Promise<StepRunDTO | null> {
    const col = await this.stepsCol(tenant);
    const doc = await col.findOne({ runId, nodeId });
    if (!doc) return null;
    const { _id: _, ...rest } = doc;
    return rest;
  }

  async getEvents(
    tenant: TenantDTO,
    runId: string,
    afterSeq = 0
  ): Promise<RunEventDTO[]> {
    const col = await this.eventsCol(tenant);
    const filter: Record<string, unknown> = { runId };
    if (afterSeq > 0) filter.seq = { $gt: afterSeq };
    const docs = await col.find(filter as Partial<RunEventDoc>, {
      sort: { seq: 1 },
    });
    return docs.map(({ _id: _, ...rest }) => rest);
  }

  async updateRunFields(
    tenant: TenantDTO,
    runId: string,
    set: Record<string, unknown>
  ): Promise<WorkflowRunDTO | null> {
    const col = await this.runsCol(tenant);
    const updated = await col.findOneAndUpdate(
      { id: runId },
      { $set: { ...set, updatedAt: new Date().toISOString() } },
      { returnDocument: "after" }
    );
    if (!updated) return null;
    const { _id: _, ...rest } = updated;
    return rest;
  }

  async updateStepFields(
    tenant: TenantDTO,
    runId: string,
    nodeId: string,
    set: Record<string, unknown>
  ): Promise<StepRunDTO | null> {
    const col = await this.stepsCol(tenant);
    const updated = await col.findOneAndUpdate(
      { runId, nodeId },
      { $set: set },
      { returnDocument: "after" }
    );
    if (!updated) return null;
    const { _id: _, ...rest } = updated;
    return rest;
  }

  async claimRunLease(
    tenant: TenantDTO,
    workerId: string,
    leaseMs: number,
    targetRunId?: string
  ): Promise<WorkflowRunDTO | null> {
    const col = await this.runsCol(tenant);
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + leaseMs).toISOString();

    const baseFilter: Record<string, unknown> = {
      id: targetRunId ?? { $exists: true },
      $or: [
        { status: "PENDING" },
        { status: "COMPENSATING", "lease.expiresAt": { $lt: nowIso } },
        { status: "COMPENSATING", lease: null },
        { status: "RUNNING", "lease.expiresAt": { $lt: nowIso } },
        { status: "RUNNING", lease: null },
      ],
    };

    const claimed = await col.findOneAndUpdate(
      baseFilter as Partial<WorkflowRunDoc>,
      {
        $set: {
          lease: { workerId, expiresAt },
          updatedAt: nowIso,
        },
        $inc: { version: 1 },
      },
      { returnDocument: "after", sort: { createdAt: 1 } }
    );

    if (!claimed) return null;
    const { _id: _, ...rest } = claimed;
    return rest;
  }

  async claimWaitingDueRun(
    tenant: TenantDTO,
    workerId: string,
    leaseMs: number
  ): Promise<WorkflowRunDTO | null> {
    const stepsCol = await this.stepsCol(tenant);
    const runsCol = await this.runsCol(tenant);
    const nowIso = new Date().toISOString();

    // Find any step whose retry timer, delay timer, or callback deadline has elapsed
    const dueSteps = await stepsCol.find(
      {
        $or: [
          { status: "RETRYING", nextAttemptAt: { $lte: nowIso } },
          { status: "SCHEDULED", nextAttemptAt: { $lte: nowIso } },
          { status: "RUNNING", callbackDeadlineAt: { $lte: nowIso } },
        ],
      } as Partial<StepRunDoc>,
      { limit: 10 }
    );
    for (const s of dueSteps) {
      const expiresAt = new Date(Date.now() + leaseMs).toISOString();
      const claimed = await runsCol.findOneAndUpdate(
        {
          id: s.runId,
          status: "WAITING",
          $or: [{ lease: null }, { "lease.expiresAt": { $lt: nowIso } }],
        } as Partial<WorkflowRunDoc>,
        {
          $set: {
            lease: { workerId, expiresAt },
            updatedAt: nowIso,
          },
          $inc: { version: 1 },
        },
        { returnDocument: "after" }
      );
      if (claimed) {
        const { _id: _, ...rest } = claimed;
        return rest;
      }
    }
    return null;
  }

  async renewLease(
    tenant: TenantDTO,
    runId: string,
    workerId: string,
    leaseMs: number
  ): Promise<boolean> {
    const col = await this.runsCol(tenant);
    const expiresAt = new Date(Date.now() + leaseMs).toISOString();
    const res = await col.updateOne(
      { id: runId, "lease.workerId": workerId } as Partial<WorkflowRunDoc>,
      { $set: { "lease.expiresAt": expiresAt, updatedAt: new Date().toISOString() } }
    );
    return res.modifiedCount > 0;
  }

  async releaseLease(
    tenant: TenantDTO,
    runId: string,
    workerId: string
  ): Promise<void> {
    const col = await this.runsCol(tenant);
    await col.updateOne(
      { id: runId, "lease.workerId": workerId } as Partial<WorkflowRunDoc>,
      { $set: { lease: null, updatedAt: new Date().toISOString() } }
    );
  }

  async recordTriggerEvent(
    tenant: TenantDTO,
    input: {
      type: string;
      payload: Record<string, unknown>;
      source: string;
      dedupeKey: string;
    }
  ): Promise<{ event: TriggerEventDTO; deduplicated: boolean }> {
    const col = await this.triggerEventsCol(tenant);
    const existing = await col.findOne({
      type: input.type,
      dedupeKey: input.dedupeKey,
    });
    if (existing) {
      const { _id: _, ...rest } = existing;
      return { event: rest, deduplicated: true };
    }

    const doc: TriggerEventDoc = {
      id: `tev_${crypto.randomBytes(6).toString("hex")}`,
      tenantId: tenant.id,
      type: input.type,
      payload: input.payload,
      source: input.source,
      dedupeKey: input.dedupeKey,
      createdAt: new Date().toISOString(),
    };

    try {
      await col.insertOne(doc);
      this.metrics.totalTriggerEvents++;
      return { event: doc, deduplicated: false };
    } catch (err: unknown) {
      if ((err as { code?: number })?.code === 11000) {
        const dup = await col.findOne({
          type: input.type,
          dedupeKey: input.dedupeKey,
        });
        if (dup) {
          const { _id: _, ...rest } = dup;
          return { event: rest, deduplicated: true };
        }
      }
      throw err;
    }
  }

  async listTriggerEvents(tenant: TenantDTO, limit = 30): Promise<TriggerEventDTO[]> {
    const col = await this.triggerEventsCol(tenant);
    const docs = await col.find({}, { sort: { createdAt: -1 }, limit });
    return docs.map(({ _id: _, ...rest }) => rest);
  }

  async recordDeadLetter(
    tenant: TenantDTO,
    entry: Omit<DeadLetterEntryStub, "id" | "tenantId" | "createdAt" | "resolvedAt">
  ): Promise<void> {
    const col = await this.dlqCol(tenant);
    await col.insertOne({
      id: `dlq_${crypto.randomBytes(6).toString("hex")}`,
      tenantId: tenant.id,
      ...entry,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    });
  }

  async getRunDashboardStats(tenant: TenantDTO) {
    const col = await this.runsCol(tenant);
    const all = await col.find(
      { id: { $exists: true } } as unknown as Partial<WorkflowRunDoc>,
      { sort: { createdAt: -1 }, limit: 200 }
    );
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const dayIso = startOfDay.toISOString();

    const byStatus: Record<string, number> = {};
    let runsToday = 0;
    let completed = 0;
    let compensated = 0;
    let durationSum = 0;
    let durationCount = 0;

    for (const r of all) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      if (r.createdAt >= dayIso) runsToday++;
      if (r.status === "COMPLETED") completed++;
      if (r.status === "COMPENSATED" || r.status === "COMPENSATION_FAILED") compensated++;
      if (r.startedAt && r.endedAt) {
        durationSum += new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime();
        durationCount++;
      }
    }

    const finished =
      completed +
      (byStatus.FAILED ?? 0) +
      (byStatus.COMPENSATED ?? 0) +
      (byStatus.COMPENSATION_FAILED ?? 0);

    const recentFailures = all
      .filter((r) => ["FAILED", "COMPENSATED", "COMPENSATION_FAILED"].includes(r.status))
      .slice(0, 6)
      .map(({ _id: _, ...rest }) => rest);

    return {
      totalRuns: all.length,
      runsToday,
      successRate: finished === 0 ? 100 : Math.round((completed / finished) * 100),
      compensations: compensated,
      avgDurationMs: durationCount === 0 ? 0 : Math.round(durationSum / durationCount),
      byStatus,
      recentFailures,
    };
  }
}
