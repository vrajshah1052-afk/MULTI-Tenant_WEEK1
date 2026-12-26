import type { IsolationMode, TenantDTO } from "@flowcraft/shared";
import type { Db } from "mongodb";
import { DedicatedDbPoolManager, type DedicatedPoolStats } from "./dedicatedPool.js";
import { GuardedCollection, type TenantScopedDoc } from "./guardedCollection.js";

export interface TenantStrategy {
  readonly mode: IsolationMode;
  databaseNameFor(tenantId: string): string;
  getDb(tenant: Pick<TenantDTO, "id">): Promise<Db>;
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
    // Week 2 hook: workflow_runs collection prepared with compound indexes
    db.collection("workflow_runs").createIndexes([
      { key: { tenantId: 1, workflowId: 1, startedAt: -1 }, name: "tenant_wf_runs_idx" },
      { key: { tenantId: 1, state: 1 }, name: "tenant_run_state_idx" },
      { key: { tenantId: 1, runId: 1 }, unique: true, name: "tenant_run_id_uq" },
    ]),
  ]);
}

export class DiscriminatorStrategy implements TenantStrategy {
  public readonly mode: IsolationMode = "discriminator";
  private readonly sharedDb: Db;
  private indexesEnsured = false;

  constructor(sharedDb: Db) {
    this.sharedDb = sharedDb;
  }

  databaseNameFor(_tenantId: string): string {
    return this.sharedDb.databaseName;
  }

  async getDb(_tenant: Pick<TenantDTO, "id">): Promise<Db> {
    return this.sharedDb;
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

  constructor(controlDb: Db, pool: DedicatedDbPoolManager) {
    this.discriminator = new DiscriminatorStrategy(controlDb);
    this.dedicatedDb = new DedicatedDbStrategy(pool);
  }

  forMode(mode: IsolationMode): TenantStrategy {
    return mode === "dedicated-db" ? this.dedicatedDb : this.discriminator;
  }

  forTenant(tenant: Pick<TenantDTO, "id" | "isolationMode">): TenantStrategy {
    return this.forMode(tenant.isolationMode);
  }
}
