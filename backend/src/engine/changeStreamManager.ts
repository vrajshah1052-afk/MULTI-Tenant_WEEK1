import crypto from "node:crypto";
import type { ChangeStream, ChangeStreamInsertDocument, ResumeToken } from "mongodb";
import type { RunEventDTO, TriggerEventDTO } from "@flowcraft/shared";
import type { DatabaseHandle } from "../db/connection.js";
import type { Logger } from "../logger.js";
import type { TenantRepository } from "../repositories/tenantRepo.js";
import type { WorkflowRepository } from "../repositories/workflowRepo.js";
import type { RunRepository } from "../repositories/runRepo.js";
import { evaluateConditionSafe } from "./safeEval.js";
import type { EngineMetrics } from "./metrics.js";
import type { SseRunStreamHub } from "./sseHub.js";

interface CheckpointDoc {
  streamName: string;
  resumeToken: ResumeToken | null;
  watcherId: string | null;
  leaseExpiresAt: string | null;
  updatedAt: string;
}

export interface StreamObservedEvent {
  nsDb: string;
  collection: string;
  tenantId: string;
  eventType?: string;
  timestamp: string;
}

/**
 * Manages client-level MongoDB Change Streams across BOTH discriminator (shared DB)
 * and dedicated-db (`tenant_*`) databases:
 * 1. `trigger_events` insert watcher -> matches published workflow triggers -> creates idempotent runs
 * 2. `workflow_runs` insert watcher -> wakes idle workers immediately
 * 3. `run_events` insert watcher -> feeds live SSE hub
 */
export class ChangeStreamManager {
  public readonly watcherId: string;
  private readonly db: DatabaseHandle;
  private readonly tenantRepo: TenantRepository;
  private readonly workflowRepo: WorkflowRepository;
  private readonly runRepo: RunRepository;
  private readonly sseHub: SseRunStreamHub;
  private readonly metrics: EngineMetrics;
  private readonly logger: Logger;
  private readonly onWorkerWake: () => void;

  private activeStreams: ChangeStream[] = [];
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;

  // Exposed for Isolation Duel Storage Proof & Change-Stream Strip UI
  public readonly observedByTenant = new Map<string, string>();
  public readonly recentEvents: StreamObservedEvent[] = [];

  constructor(deps: {
    db: DatabaseHandle;
    tenantRepo: TenantRepository;
    workflowRepo: WorkflowRepository;
    runRepo: RunRepository;
    sseHub: SseRunStreamHub;
    metrics: EngineMetrics;
    logger: Logger;
    onWorkerWake?: () => void;
  }) {
    this.watcherId = `csm_${crypto.randomBytes(4).toString("hex")}`;
    this.db = deps.db;
    this.tenantRepo = deps.tenantRepo;
    this.workflowRepo = deps.workflowRepo;
    this.runRepo = deps.runRepo;
    this.sseHub = deps.sseHub;
    this.metrics = deps.metrics;
    this.logger = deps.logger;
    this.onWorkerWake = deps.onWorkerWake ?? (() => undefined);
  }

  private checkpointsCol() {
    return this.db.controlDb.collection<CheckpointDoc>("stream_checkpoints");
  }

  async loadResumeToken(streamName: string): Promise<ResumeToken | null> {
    const doc = await this.checkpointsCol().findOne({ streamName });
    return doc?.resumeToken ?? null;
  }

  async saveResumeToken(streamName: string, token: ResumeToken | null): Promise<void> {
    await this.checkpointsCol().updateOne(
      { streamName },
      {
        $set: {
          streamName,
          resumeToken: token,
          watcherId: this.watcherId,
          leaseExpiresAt: new Date(Date.now() + 20_000).toISOString(),
          updatedAt: new Date().toISOString(),
        },
      },
      { upsert: true }
    );
  }

  async start(): Promise<boolean> {
    if (!this.db.supportsTransactions) {
      this.logger.warn(
        "MongoDB is not running as a replica set — Change Streams disabled (falling back to polling & direct dispatch)."
      );
      return false;
    }

    this.closed = false;
    await this.openStreams();
    return true;
  }

  private async openStreams(): Promise<void> {
    if (this.closed) return;
    await this.closeStreams();

    const controlDbName = this.db.controlDb.databaseName;
    const dbFilter = {
      $or: [
        { "ns.db": controlDbName },
        { "ns.db": { $regex: "^tenant_" } },
      ],
    };

    try {
      // 1. Trigger Events Stream
      const trigResume = await this.loadResumeToken("trigger_events");
      const trigStream = this.db.client.watch(
        [
          {
            $match: {
              operationType: "insert",
              "ns.coll": "trigger_events",
              ...dbFilter,
            },
          },
        ],
        {
          fullDocument: "updateLookup",
          ...(trigResume ? { resumeAfter: trigResume } : {}),
        }
      );

      trigStream.on("change", (change) => {
        if (change.operationType === "invalidate") {
          this.scheduleReconnect("trigger_events invalidated");
          return;
        }
        if (change.operationType === "insert") {
          void this.handleTriggerInsert(
            change as ChangeStreamInsertDocument<TriggerEventDTO>
          ).then(() => this.saveResumeToken("trigger_events", change._id));
        }
      });
      trigStream.on("error", (err) => {
        this.logger.warn({ err: err.message }, "trigger_events change stream error");
        this.scheduleReconnect(err.message);
      });

      // 2. Workflow Runs Insert Stream (wakes idle workers immediately)
      const runsStream = this.db.client.watch([
        {
          $match: {
            operationType: "insert",
            "ns.coll": "workflow_runs",
            ...dbFilter,
          },
        },
      ]);
      runsStream.on("change", (change) => {
        if (change.operationType === "insert") {
          const nsDb = change.ns?.db ?? "";
          const doc = change.fullDocument as { tenantId?: string } | undefined;
          if (doc?.tenantId) {
            this.observedByTenant.set(doc.tenantId, nsDb);
            this.recordObserved(nsDb, "workflow_runs", doc.tenantId);
          }
          this.onWorkerWake();
        }
      });
      runsStream.on("error", (err) => {
        this.logger.warn({ err: err.message }, "workflow_runs change stream error");
        this.scheduleReconnect(err.message);
      });

      // 3. Run Events Stream (feeds SSE hub for live UI)
      const eventsStream = this.db.client.watch(
        [
          {
            $match: {
              operationType: "insert",
              "ns.coll": "run_events",
              ...dbFilter,
            },
          },
        ],
        { fullDocument: "updateLookup" }
      );
      eventsStream.on("change", (change) => {
        if (change.operationType === "insert" && change.fullDocument) {
          const ev = change.fullDocument as RunEventDTO;
          const nsDb = change.ns?.db ?? "";
          this.observedByTenant.set(ev.tenantId, nsDb);
          this.recordObserved(nsDb, "run_events", ev.tenantId, ev.type);
          this.sseHub.publish(ev.tenantId, ev.runId, ev);
        }
      });
      eventsStream.on("error", (err) => {
        this.logger.warn({ err: err.message }, "run_events change stream error");
        this.scheduleReconnect(err.message);
      });

      this.activeStreams = [trigStream, runsStream, eventsStream];
      this.reconnectAttempts = 0;
      this.logger.info(
        { watcherId: this.watcherId },
        "Client-level MongoDB Change Streams active (shared + tenant_* DBs)"
      );
    } catch (err) {
      this.logger.error({ err }, "Failed to open change streams");
      this.scheduleReconnect(err instanceof Error ? err.message : "unknown");
    }
  }

  private recordObserved(
    nsDb: string,
    collection: string,
    tenantId: string,
    eventType?: string
  ) {
    this.metrics.changeStreamEventsSeen++;
    this.recentEvents.push({
      nsDb,
      collection,
      tenantId,
      eventType,
      timestamp: new Date().toISOString(),
    });
    if (this.recentEvents.length > 60) this.recentEvents.shift();
  }

  private async handleTriggerInsert(
    change: ChangeStreamInsertDocument<TriggerEventDTO>
  ): Promise<void> {
    const ev = change.fullDocument;
    if (!ev) return;
    const nsDb = change.ns?.db ?? "";
    this.observedByTenant.set(ev.tenantId, nsDb);
    this.recordObserved(nsDb, "trigger_events", ev.tenantId, ev.type);

    await this.dispatchTriggerEvent(ev);
  }

  /**
   * Matches an ingested TriggerEvent against published workflows for that tenant
   * and creates idempotent runs. Exposed for direct fallback dispatch when Change Streams
   * are disabled on standalone MongoDB.
   */
  async dispatchTriggerEvent(ev: TriggerEventDTO): Promise<string[]> {
    const tenant = await this.tenantRepo.findByIdOrSlug(ev.tenantId);
    if (!tenant || tenant.status !== "active") return [];

    const createdRunIds: string[] = [];
    const workflows = await this.workflowRepo.list(tenant);

    for (const wf of workflows) {
      if (wf.status !== "published" || wf.latestVersion < 1) continue;
      const triggers = wf.triggers ?? [];
      const matching = triggers.find((t) => {
        if (!t.enabled || t.eventType !== ev.type) return false;
        if (!t.filterExpression?.trim()) return true;
        try {
          return evaluateConditionSafe(t.filterExpression, {
            payload: ev.payload,
            event: ev,
          });
        } catch {
          return false;
        }
      });
      if (!matching) continue;

      const versions = await this.workflowRepo.listVersions(tenant, wf.id);
      const latest = versions[0];
      if (!latest) continue;

      const { run } = await this.runRepo.createRun({
        tenant,
        workflowId: wf.id,
        workflowName: wf.name,
        versionId: latest.id,
        versionNumber: latest.versionNumber,
        graph: latest.executionGraph,
        compensationPolicy: wf.compensationPolicy,
        input: ev.payload,
        trigger: {
          type: "event",
          eventId: ev.id,
          eventType: ev.type,
        },
        idempotencyKey: `evt:${ev.id}`,
      });

      const lagMs = Math.max(
        0,
        new Date(run.createdAt).getTime() - new Date(ev.createdAt).getTime()
      );
      this.metrics.eventToPending.push(lagMs);
      createdRunIds.push(run.id);
    }

    if (createdRunIds.length > 0) {
      this.onWorkerWake();
    }
    return createdRunIds;
  }

  private scheduleReconnect(reason: string): void {
    if (this.closed || this.reconnectTimer) return;
    this.metrics.changeStreamReconnects++;
    this.reconnectAttempts++;
    const delayMs = Math.min(500 * Math.pow(2, this.reconnectAttempts - 1), 10_000);
    this.logger.info({ reason, delayMs }, "Scheduling change stream reconnect");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.openStreams();
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private async closeStreams(): Promise<void> {
    const streams = this.activeStreams;
    this.activeStreams = [];
    await Promise.allSettled(streams.map((s) => s.close()));
  }

  async stop(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.closeStreams();
  }
}
