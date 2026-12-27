import { MongoClient, type Db } from "mongodb";
import type { AppConfig } from "../config.js";
import type { Logger } from "../logger.js";
import { DedicatedDbPoolManager } from "./dedicatedPool.js";
import { TenantStrategyRegistry } from "./tenantStrategy.js";

export interface DatabaseHandle {
  client: MongoClient;
  controlDb: Db;
  poolManager: DedicatedDbPoolManager;
  strategies: TenantStrategyRegistry;
  supportsTransactions: boolean;
  healthCheck: () => Promise<boolean>;
  close: () => Promise<void>;
}

export async function connectDatabase(
  config: AppConfig,
  logger: Logger
): Promise<DatabaseHandle> {
  const client = new MongoClient(config.MONGODB_URI, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 5_000,
  });
  await client.connect();
  const controlDb = client.db(config.MONGODB_CONTROL_DB);

  // Detect replica set support (required for Change Streams & multi-doc transactions)
  let supportsTransactions = false;
  try {
    const hello = await controlDb.command({ hello: 1 });
    supportsTransactions = Boolean(hello.setName);
  } catch {
    supportsTransactions = false;
  }

  // Ensure control-plane indexes
  await Promise.all([
    controlDb.collection("tenants").createIndexes([
      { key: { id: 1 }, unique: true, name: "tenant_id_uq" },
      { key: { slug: 1 }, unique: true, name: "tenant_slug_uq" },
    ]),
    controlDb.collection("api_keys").createIndexes([
      { key: { id: 1 }, unique: true, name: "api_key_id_uq" },
      { key: { prefix: 1 }, name: "api_key_prefix_idx" },
      { key: { tenantId: 1, status: 1 }, name: "api_key_tenant_status_idx" },
    ]),
    // Week 2 control-plane collections
    controlDb.collection("stream_checkpoints").createIndexes([
      { key: { streamName: 1 }, unique: true, name: "stream_name_uq" },
    ]),
    controlDb.collection("duels").createIndexes([
      { key: { duelId: 1 }, unique: true, name: "duel_id_uq" },
      { key: { createdAt: -1 }, name: "duel_created_idx" },
    ]),
  ]);

  const poolManager = new DedicatedDbPoolManager({
    uri: config.MONGODB_URI,
    maxConnections: config.MONGODB_DEDICATED_POOL_MAX,
    idleEvictionMs: config.MONGODB_DEDICATED_IDLE_MS,
    maxPoolSizePerTenant: config.MONGODB_DEDICATED_MAX_POOL_SIZE,
    logger,
  });

  const strategies = new TenantStrategyRegistry(controlDb, client, poolManager);
  await strategies.discriminator.ensureIndexes({ id: "control" });

  logger.info(
    { controlDb: config.MONGODB_CONTROL_DB, supportsTransactions },
    "Connected to MongoDB and initialized tenant strategies"
  );

  return {
    client,
    controlDb,
    poolManager,
    strategies,
    supportsTransactions,
    healthCheck: async () => {
      try {
        await controlDb.command({ ping: 1 });
        return true;
      } catch {
        return false;
      }
    },
    close: async () => {
      await poolManager.closeAll();
      await client.close();
      logger.info("MongoDB connections closed cleanly");
    },
  };
}
