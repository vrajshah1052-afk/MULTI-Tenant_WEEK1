import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { connectDatabase } from "./db/connection.js";
import { createApp } from "./app.js";
import { RunWebSocketServer } from "./engine/wsStreamServer.js";

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);

  const db = await connectDatabase(config, logger);
  const bundle = createApp({ config, db, logger });

  if (config.CHANGE_STREAMS_ENABLED) {
    const active = await bundle.changeStreamManager.start();
    bundle.setChangeStreamsActive(active);
  }
  if (config.WORKER_IN_PROCESS) {
    bundle.worker.start();
  }

  const server = bundle.app.listen(config.PORT, config.HOST, () => {
    logger.info(
      {
        host: config.HOST,
        port: config.PORT,
        env: config.NODE_ENV,
        demoMode: config.PLATFORM_DEMO_MODE,
        workerInProcess: config.WORKER_IN_PROCESS,
        replicaSet: db.supportsTransactions,
        wsPath: "/ws/runs",
      },
      "Flowcraft API server listening"
    );
  });

  const wsServer = new RunWebSocketServer({
    server,
    path: "/ws/runs",
    config,
    logger,
    tenantRepo: bundle.tenantRepo,
    apiKeyRepo: bundle.apiKeyRepo,
    runRepo: bundle.runRepo,
    streamGateway: bundle.sseHub,
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Graceful shutdown initiated");
    await wsServer.close();
    server.close(async () => {
      await bundle.changeStreamManager.stop();
      await bundle.worker.stop();
      await bundle.rateLimiter.close();
      await db.close();
      process.exit(0);
    });
    setTimeout(() => {
      logger.error("Forced exit after shutdown timeout");
      process.exit(1);
    }, 10_000).unref();
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Failed to start Flowcraft API:", err);
  process.exit(1);
});
