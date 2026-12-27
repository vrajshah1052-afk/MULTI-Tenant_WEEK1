import { MongoClient, type Db } from "mongodb";
import type { Logger } from "../logger.js";

export interface DedicatedPoolEntry {
  dbName: string;
  tenantId: string;
  client: MongoClient;
  db: Db;
  lastUsedAt: number;
  createdAt: number;
}

export interface DedicatedPoolStats {
  activeConnections: number;
  maxConnections: number;
  idleEvictionMs: number;
  maxPoolSizePerTenant: number;
  evictions: number;
  cacheHits: number;
  cacheMisses: number;
  databases: Array<{ dbName: string; tenantId: string; idleMs: number }>;
}

/**
 * Manages dedicated MongoDB database connections with:
 * - LRU eviction when maxConnections is reached
 * - Periodic idle eviction
 * - Health check across pooled connections
 * - Graceful shutdown
 */
export class DedicatedDbPoolManager {
  private readonly uri: string;
  private readonly maxConnections: number;
  private readonly idleEvictionMs: number;
  private readonly maxPoolSizePerTenant: number;
  private readonly logger: Logger;
  private readonly cache = new Map<string, DedicatedPoolEntry>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private evictions = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private closed = false;

  constructor(options: {
    uri: string;
    maxConnections: number;
    idleEvictionMs: number;
    maxPoolSizePerTenant: number;
    logger: Logger;
  }) {
    this.uri = options.uri;
    this.maxConnections = options.maxConnections;
    this.idleEvictionMs = options.idleEvictionMs;
    this.maxPoolSizePerTenant = options.maxPoolSizePerTenant;
    this.logger = options.logger;

    const sweepInterval = Math.min(Math.max(this.idleEvictionMs / 2, 5_000), 60_000);
    this.sweepTimer = setInterval(() => {
      void this.evictIdle();
    }, sweepInterval);
    this.sweepTimer.unref();
  }

  public dbNameFor(tenantId: string): string {
    const safe = tenantId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
    return `tenant_${safe}`;
  }

  async getDb(tenantId: string): Promise<Db> {
    if (this.closed) {
      throw new Error("DedicatedDbPoolManager is shut down.");
    }
    const dbName = this.dbNameFor(tenantId);
    const existing = this.cache.get(dbName);
    if (existing) {
      // Refresh LRU order (delete + re-insert moves key to newest position)
      this.cache.delete(dbName);
      existing.lastUsedAt = Date.now();
      this.cache.set(dbName, existing);
      this.cacheHits++;
      return existing.db;
    }

    this.cacheMisses++;

    // Evict least-recently-used entry if at capacity
    while (this.cache.size >= this.maxConnections) {
      const oldestKey = this.cache.keys().next().value;
      if (!oldestKey) break;
      await this.evictKey(oldestKey, "lru");
    }

    const client = new MongoClient(this.uri, {
      maxPoolSize: this.maxPoolSizePerTenant,
      minPoolSize: 0,
      serverSelectionTimeoutMS: 5_000,
    });
    await client.connect();
    const db = client.db(dbName);
    const entry: DedicatedPoolEntry = {
      dbName,
      tenantId,
      client,
      db,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    };
    this.cache.set(dbName, entry);
    this.logger.debug({ dbName, tenantId }, "Opened dedicated tenant DB pool");
    return db;
  }

  async getClient(tenantId: string): Promise<MongoClient> {
    await this.getDb(tenantId);
    const dbName = this.dbNameFor(tenantId);
    const entry = this.cache.get(dbName);
    if (!entry) {
      throw new Error(`Dedicated client pool missing for tenant "${tenantId}".`);
    }
    return entry.client;
  }

  private async evictKey(key: string, reason: "lru" | "idle"): Promise<void> {
    const entry = this.cache.get(key);
    if (!entry) return;
    this.cache.delete(key);
    this.evictions++;
    try {
      await entry.client.close();
    } catch (err) {
      this.logger.warn({ err, dbName: key }, "Error closing evicted tenant DB client");
    }
    this.logger.debug({ dbName: key, reason }, "Evicted dedicated tenant DB pool");
  }

  async evictIdle(): Promise<number> {
    const now = Date.now();
    const toEvict: string[] = [];
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.lastUsedAt > this.idleEvictionMs) {
        toEvict.push(key);
      }
    }
    for (const key of toEvict) {
      await this.evictKey(key, "idle");
    }
    return toEvict.length;
  }

  async healthCheck(): Promise<{ healthy: boolean; checked: number; failed: string[] }> {
    const failed: string[] = [];
    for (const [dbName, entry] of this.cache.entries()) {
      try {
        await entry.db.command({ ping: 1 });
      } catch {
        failed.push(dbName);
      }
    }
    return {
      healthy: failed.length === 0,
      checked: this.cache.size,
      failed,
    };
  }

  getStats(): DedicatedPoolStats {
    const now = Date.now();
    return {
      activeConnections: this.cache.size,
      maxConnections: this.maxConnections,
      idleEvictionMs: this.idleEvictionMs,
      maxPoolSizePerTenant: this.maxPoolSizePerTenant,
      evictions: this.evictions,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      databases: Array.from(this.cache.values()).map((e) => ({
        dbName: e.dbName,
        tenantId: e.tenantId,
        idleMs: now - e.lastUsedAt,
      })),
    };
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    const entries = Array.from(this.cache.values());
    this.cache.clear();
    await Promise.allSettled(entries.map((e) => e.client.close()));
  }
}
