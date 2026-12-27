import type { IsolationMode, TenantDTO } from "@flowcraft/shared";
import type { Db, MongoClient } from "mongodb";
import { DedicatedDbPoolManager, type DedicatedPoolStats } from "./dedicatedPool.js";
import { GuardedCollection, type TenantScopedDoc } from "./guardedCollection.js";

export interface TenantStrategy {
  readonly mode: IsolationMode;
  databaseNameFor(tenantId: string): string;
  getDb(tenant: Pick<TenantDTO, "id">): Promise<Db>;
  getClientForTenant(tenant: Pick<TenantDTO, "id">): Promise<MongoClient>;
  getCollection<T extends TenantScopedDoc>(
    tenant: Pick<TenantDTO, "id">,
    collectionName: string
  ): Promise<GuardedCollection<T>>;
  ensureIndexes(tenant: Pick<TenantDTO, "id">): Promise<void>;
  diagnostics(): Promise<Record<string, unknown>>;
}

async function ensureTenantCollectionIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection("workflows").createIndexes([
      { key: { tenantId: 1, updatedAt: -1 }, name: "tenant_updated_idx" },
      { key: { tenantId: 1, status: 1 }, name: "tenant_status_idx" },
      { key: { tenantId: 1, id: 1 }, unique: true, name: "tenant_workflow_id_uq" },
    ]),
    db.collection("workflow_versions").createIndexes([
      {
        key: { tenantId: 1, workflowId: 1, versionNumber: -1 },
        unique: true,
        name: "tenant_wf_version_uq",
      },
      { key: { tenantId: 1, hash: 1 }, name: "tenant_version_hash_idx" },
    ]),
    db.collection("audit_logs").createIndexes([
      { key: { tenantId: 1, timestamp: -1 }, name: "tenant_audit_ts_idx" },
      { key: { tenantId: 1, action: 1 }, name: "tenant_audit_action_idx" },
    ]),
    // Week 2: workflow_runs — drop obsolete non-sparse Week 1 stub index if present
    db.collection("workflow_runs")
      .dropIndex("tenant_run_id_uq")
      .catch(() => undefined)
      .then(() =>
        db.collection("workflow_runs").createIndexes([
          { key: { tenantId: 1, id: 1 }, unique: true, sparse: true, name: "tenant_run_id_w2_uq" },
          { key: { tenantId: 1, status: 1, updatedAt: -1 }, name: "tenant_run_status_idx" },
          { key: { tenantId: 1, workflowId: 1, createdAt: -1 }, name: "tenant_wf_runs_w2_idx" },
          {
            key: { tenantId: 1, workflowId: 1, idempotencyKey: 1 },
            unique: true,
            partialFilterExpression: { idempotencyKey: { $type: "string" } },
            name: "tenant_wf_idem_uq",
          },
          {
            key: { tenantId: 1, workflowId: 1, "trigger.eventId": 1 },
            unique: true,
            partialFilterExpression: { "trigger.eventId": { $type: "string" } },
            name: "tenant_wf_trigger_event_uq",
          },
          { key: { status: 1, "lease.expiresAt": 1 }, name: "run_lease_claim_idx" },
        ])
      ),
    // Week 2: step_runs
    db.collection("step_runs").createIndexes([
      { key: { tenantId: 1, runId: 1, nodeId: 1 }, unique: true, name: "tenant_run_node_uq" },
      { key: { tenantId: 1, runId: 1, completionSeq: -1 }, name: "tenant_run_comp_seq_idx" },
      { key: { tenantId: 1, status: 1, nextAttemptAt: 1 }, name: "tenant_step_retry_idx" },
    ]),
    // Week 2: append-only run_events
    db.collection("run_events").createIndexes([
      { key: { tenantId: 1, runId: 1, seq: 1 }, unique: true, name: "tenant_run_seq_uq" },
      { key: { tenantId: 1, runId: 1, timestamp: 1 }, name: "tenant_run_ev_ts_idx" },
    ]),
    // Week 2: trigger_events
    db.collection("trigger_events").createIndexes([
      { key: { tenantId: 1, type: 1, dedupeKey: 1 }, unique: true, name: "tenant_ev_dedupe_uq" },
      { key: { tenantId: 1, createdAt: -1 }, name: "tenant_ev_created_idx" },
    ]),
    // Week 3 hook stub: dead_letter_queue
    db.collection("dead_letter_queue").createIndexes([
      { key: { tenantId: 1, createdAt: -1 }, name: "tenant_dlq_created_idx" },
      { key: { tenantId: 1, runId: 1 }, name: "tenant_dlq_run_idx" },
    ]),
  ]);
}

export class DiscriminatorStrategy implements TenantStrategy {
  public readonly mode: IsolationMode = "discriminator";
  private readonly sharedDb: Db;
  private readonly sharedClient: MongoClient;
  private indexesEnsured = false;

  constructor(sharedDb: Db, sharedClient: MongoClient) {
    this.sharedDb = sharedDb;
    this.sharedClient = sharedClient;
  }

  databaseNameFor(_tenantId: string): string {
    return this.sharedDb.databaseName;
  }

  async getDb(_tenant: Pick<TenantDTO, "id">): Promise<Db> {
    return this.sharedDb;
  }

  async getClientForTenant(_tenant: Pick<TenantDTO, "id">): Promise<MongoClient> {
    return this.sharedClient;
  }

  async getCollection<T extends TenantScopedDoc>(
    tenant: Pick<TenantDTO, "id">,
    collectionName: string
  ): Promise<GuardedCollection<T>> {
    return new GuardedCollection<T>(
      this.sharedDb.collection<T>(collectionName),
      tenant.id
    );
  }

  async ensureIndexes(_tenant: Pick<TenantDTO, "id">): Promise<void> {
    if (this.indexesEnsured) return;
    await ensureTenantCollectionIndexes(this.sharedDb);
    this.indexesEnsured = true;
  }

  async diagnostics(): Promise<Record<string, unknown>> {
    const collections = await this.sharedDb.listCollections().toArray();
    return {
      strategy: this.mode,
      sharedDatabase: this.sharedDb.databaseName,
      collectionCount: collections.length,
      guardActive: true,
    };
  }
}

export class DedicatedDbStrategy implements TenantStrategy {
  public readonly mode: IsolationMode = "dedicated-db";
  private readonly pool: DedicatedDbPoolManager;
  private readonly indexedDbs = new Set<string>();

  constructor(pool: DedicatedDbPoolManager) {
    this.pool = pool;
  }

  databaseNameFor(tenantId: string): string {
    return this.pool.dbNameFor(tenantId);
  }

  async getDb(tenant: Pick<TenantDTO, "id">): Promise<Db> {
    return this.pool.getDb(tenant.id);
  }

  async getClientForTenant(tenant: Pick<TenantDTO, "id">): Promise<MongoClient> {
    return this.pool.getClient(tenant.id);
  }

  async getCollection<T extends TenantScopedDoc>(
    tenant: Pick<TenantDTO, "id">,
    collectionName: string
  ): Promise<GuardedCollection<T>> {
    const db = await this.pool.getDb(tenant.id);
    // Defense-in-depth: even inside a physically separate DB, wrap with GuardedCollection.
    return new GuardedCollection<T>(db.collection<T>(collectionName), tenant.id);
  }

  async ensureIndexes(tenant: Pick<TenantDTO, "id">): Promise<void> {
    const dbName = this.databaseNameFor(tenant.id);
    if (this.indexedDbs.has(dbName)) return;
    const db = await this.pool.getDb(tenant.id);
    await ensureTenantCollectionIndexes(db);
    this.indexedDbs.add(dbName);
  }

  async diagnostics(): Promise<Record<string, unknown>> {
    const stats: DedicatedPoolStats = this.pool.getStats();
    const health = await this.pool.healthCheck();
    return {
      strategy: this.mode,
      pool: stats,
      health,
      guardActive: true,
    };
  }
}

export class TenantStrategyRegistry {
  public readonly discriminator: DiscriminatorStrategy;
  public readonly dedicatedDb: DedicatedDbStrategy;

  constructor(controlDb: Db, sharedClient: MongoClient, pool: DedicatedDbPoolManager) {
    this.discriminator = new DiscriminatorStrategy(controlDb, sharedClient);
    this.dedicatedDb = new DedicatedDbStrategy(pool);
  }

  forMode(mode: IsolationMode): TenantStrategy {
    return mode === "dedicated-db" ? this.dedicatedDb : this.discriminator;
  }

  forTenant(tenant: Pick<TenantDTO, "id" | "isolationMode">): TenantStrategy {
    return this.forMode(tenant.isolationMode);
  }
}
