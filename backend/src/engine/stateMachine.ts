import crypto from "node:crypto";
import {
  IllegalTransitionError,
  isLegalRunTransition,
  isLegalStepTransition,
  type RunEventDTO,
  type RunStatus,
  type StepRunDTO,
  type StepStatus,
  type TenantDTO,
  type WorkflowRunDTO,
} from "@flowcraft/shared";
import type { ClientSession } from "mongodb";
import type { TenantScopedDoc } from "../db/guardedCollection.js";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";

export interface WorkflowRunDoc extends WorkflowRunDTO, TenantScopedDoc {}
export interface StepRunDoc extends StepRunDTO, TenantScopedDoc {}
export interface RunEventDoc extends RunEventDTO, TenantScopedDoc {}

export interface TransitionRunOptions {
  tenant: TenantDTO;
  runId: string;
  from: RunStatus;
  to: RunStatus;
  expectedVersion?: number;
  set?: Record<string, unknown>;
  eventType?: string;
  eventMessage?: string;
  eventPayload?: Record<string, unknown>;
}

export interface TransitionStepOptions {
  tenant: TenantDTO;
  runId: string;
  nodeId: string;
  from: StepStatus;
  to: StepStatus;
  set?: Record<string, unknown>;
  eventType?: string;
  eventMessage?: string;
  eventPayload?: Record<string, unknown>;
}

/**
 * Single authoritative state-machine transition service.
 * Enforces declarative transition tables, performs atomic compare-and-swap updates,
 * and appends monotonically sequenced `run_events` inside the SAME MongoDB transaction
 * when running on a replica set.
 */
export class StateMachineEngine {
  private readonly strategies: TenantStrategyRegistry;
  private readonly supportsTransactions: boolean;

  constructor(
    strategies: TenantStrategyRegistry,
    supportsTransactions: boolean
  ) {
    this.strategies = strategies;
    this.supportsTransactions = supportsTransactions;
  }

  private async withOptionalTx<T>(
    tenant: TenantDTO,
    fn: (session?: ClientSession) => Promise<T>
  ): Promise<T> {
    if (!this.supportsTransactions) {
      return fn(undefined);
    }
    const client = await this.strategies.forTenant(tenant).getClientForTenant(tenant);
    const session = client.startSession();
    try {
      let out!: T;
      await session.withTransaction(async () => {
        out = await fn(session);
      });
      return out;
    } finally {
      await session.endSession();
    }
  }

  private async nextEventSeq(
    tenant: TenantDTO,
    runId: string,
    session?: ClientSession
  ): Promise<number> {
    const eventsCol = await this.strategies
      .forTenant(tenant)
      .getCollection<RunEventDoc>(tenant, "run_events");
    const last = await eventsCol.find(
      { runId },
      { sort: { seq: -1 }, limit: 1, session }
    );
    return (last[0]?.seq ?? 0) + 1;
  }

  async appendSystemEvent(
    tenant: TenantDTO,
    runId: string,
    event: {
      type: string;
      message: string;
      nodeId?: string | null;
      payload?: Record<string, unknown>;
    },
    session?: ClientSession
  ): Promise<RunEventDTO> {
    const eventsCol = await this.strategies
      .forTenant(tenant)
      .getCollection<RunEventDoc>(tenant, "run_events");
    const seq = await this.nextEventSeq(tenant, runId, session);
    const doc: RunEventDoc = {
      id: `rev_${crypto.randomBytes(6).toString("hex")}`,
      tenantId: tenant.id,
      runId,
      seq,
      entity: "system",
      nodeId: event.nodeId ?? null,
      fromStatus: null,
      toStatus: null,
      type: event.type,
      message: event.message,
      payload: event.payload ?? {},
      timestamp: new Date().toISOString(),
    };
    await eventsCol.insertOne(doc, { session });
    return doc;
  }

  async transitionRun(opts: TransitionRunOptions): Promise<{
    run: WorkflowRunDTO;
    event: RunEventDTO;
  }> {
    if (!isLegalRunTransition(opts.from, opts.to)) {
      throw new IllegalTransitionError("run", opts.runId, opts.from, opts.to);
    }

    return this.withOptionalTx(opts.tenant, async (session) => {
      const strategy = this.strategies.forTenant(opts.tenant);
      const runsCol = await strategy.getCollection<WorkflowRunDoc>(
        opts.tenant,
        "workflow_runs"
      );
      const eventsCol = await strategy.getCollection<RunEventDoc>(
        opts.tenant,
        "run_events"
      );

      const now = new Date().toISOString();
      const filter: Record<string, unknown> = {
        id: opts.runId,
        status: opts.from,
      };
      if (opts.expectedVersion !== undefined) {
        filter.version = opts.expectedVersion;
      }

      const updateSet: Record<string, unknown> = {
        ...(opts.set ?? {}),
        status: opts.to,
        updatedAt: now,
      };

      const updated = await runsCol.findOneAndUpdate(
        filter as Partial<WorkflowRunDoc>,
        {
          $set: updateSet,
          $inc: { version: 1 },
        },
        { returnDocument: "after", session }
      );

      if (!updated) {
        const current = await runsCol.findOne({ id: opts.runId }, { session });
        if (!current) {
          throw new Error(`Run "${opts.runId}" not found for tenant "${opts.tenant.id}".`);
        }
        throw new IllegalTransitionError(
          "run",
          opts.runId,
          current.status,
          opts.to
        );
      }

      const seq = await this.nextEventSeq(opts.tenant, opts.runId, session);
      const eventDoc: RunEventDoc = {
        id: `rev_${crypto.randomBytes(6).toString("hex")}`,
        tenantId: opts.tenant.id,
        runId: opts.runId,
        seq,
        entity: "run",
        nodeId: null,
        fromStatus: opts.from,
        toStatus: opts.to,
        type: opts.eventType ?? `run.${opts.to.toLowerCase()}`,
        message: opts.eventMessage ?? `Run transitioned ${opts.from} → ${opts.to}`,
        payload: opts.eventPayload ?? {},
        timestamp: now,
      };
      await eventsCol.insertOne(eventDoc, { session });

      const { _id: _r, ...runDto } = updated;
      return { run: runDto, event: eventDoc };
    });
  }

  async transitionStep(opts: TransitionStepOptions): Promise<{
    step: StepRunDTO;
    event: RunEventDTO;
  }> {
    if (!isLegalStepTransition(opts.from, opts.to)) {
      throw new IllegalTransitionError(
        "step",
        `${opts.runId}:${opts.nodeId}`,
        opts.from,
        opts.to
      );
    }

    return this.withOptionalTx(opts.tenant, async (session) => {
      const strategy = this.strategies.forTenant(opts.tenant);
      const stepsCol = await strategy.getCollection<StepRunDoc>(
        opts.tenant,
        "step_runs"
      );
      const eventsCol = await strategy.getCollection<RunEventDoc>(
        opts.tenant,
        "run_events"
      );

      const now = new Date().toISOString();
      const updated = await stepsCol.findOneAndUpdate(
        {
          runId: opts.runId,
          nodeId: opts.nodeId,
          status: opts.from,
        },
        {
          $set: {
            ...(opts.set ?? {}),
            status: opts.to,
          },
        },
        { returnDocument: "after", session }
      );

      if (!updated) {
        const current = await stepsCol.findOne(
          { runId: opts.runId, nodeId: opts.nodeId },
          { session }
        );
        if (!current) {
          throw new Error(
            `Step "${opts.nodeId}" not found on run "${opts.runId}".`
          );
        }
        throw new IllegalTransitionError(
          "step",
          `${opts.runId}:${opts.nodeId}`,
          current.status,
          opts.to
        );
      }

      const seq = await this.nextEventSeq(opts.tenant, opts.runId, session);
      const eventDoc: RunEventDoc = {
        id: `rev_${crypto.randomBytes(6).toString("hex")}`,
        tenantId: opts.tenant.id,
        runId: opts.runId,
        seq,
        entity: "step",
        nodeId: opts.nodeId,
        fromStatus: opts.from,
        toStatus: opts.to,
        type: opts.eventType ?? `step.${opts.to.toLowerCase()}`,
        message:
          opts.eventMessage ??
          `Step "${opts.nodeId}" transitioned ${opts.from} → ${opts.to}`,
        payload: opts.eventPayload ?? {},
        timestamp: now,
      };
      await eventsCol.insertOne(eventDoc, { session });

      const { _id: _s, ...stepDto } = updated;
      return { step: stepDto, event: eventDoc };
    });
  }
}
