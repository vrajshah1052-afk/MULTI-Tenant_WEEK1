import { MongoMemoryServer } from "mongodb-memory-server";
import { loadConfig } from "../../src/config.js";
import { createLogger } from "../../src/logger.js";
import { connectDatabase, type DatabaseHandle } from "../../src/db/connection.js";
import { createApp, type AppBundle } from "../../src/app.js";

export interface TestHarness {
  mongod: MongoMemoryServer | null;
  db: DatabaseHandle;
  bundle: AppBundle;
  cleanup: () => Promise<void>;
}

export async function setupTestHarness(): Promise<TestHarness> {
  const externalUri = process.env.TEST_MONGODB_URI;
  const mongod = externalUri ? null : await MongoMemoryServer.create();
  const uri = externalUri ?? mongod!.getUri();
  const controlDbName = externalUri
    ? `flowcraft_test_control_${Date.now()}`
    : "flowcraft_test_control";

  const config = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    MONGODB_URI: uri,
    MONGODB_CONTROL_DB: controlDbName,
    REDIS_ENABLED: process.env.TEST_REDIS_URL ? "true" : "false",
    REDIS_URL: process.env.TEST_REDIS_URL ?? "redis://localhost:6379",
    API_KEY_HMAC_SECRET: "integration-test-hmac-secret-0123456789abcdef",
  });
  const logger = createLogger("silent");
  const db = await connectDatabase(config, logger);
  const bundle = createApp({ config, db, logger });

  return {
    mongod,
    db,
    bundle,
    cleanup: async () => {
      await bundle.rateLimiter.close();
      if (externalUri) {
        await db.controlDb.dropDatabase().catch(() => undefined);
      }
      await db.close();
      if (mongod) await mongod.stop();
    },
  };
}
