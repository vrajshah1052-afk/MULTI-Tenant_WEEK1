import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { connectDatabase } from "./db/connection.js";
import { TenantRepository } from "./repositories/tenantRepo.js";
import { WorkflowRepository } from "./repositories/workflowRepo.js";
import { AuditRepository } from "./repositories/auditRepo.js";
import { RunRepository } from "./repositories/runRepo.js";
import { StateMachineEngine } from "./engine/stateMachine.js";
import { EngineMetrics } from "./engine/metrics.js";
import { WorkflowExecutor } from "./engine/executor.js";
import { SafeJsonScriptRunner } from "./engine/scriptRunner.js";
import { SandboxedScriptRunner } from "./engine/sandbox/sandboxedScriptRunner.js";
import { WorkflowWorker } from "./engine/worker.js";
import { SseRunStreamHub } from "./engine/sseHub.js";
import { ChangeStreamManager } from "./engine/changeStreamManager.js";

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const db = await connectDatabase(config, logger);

  const metrics = new EngineMetrics();
  const tenantRepo = new TenantRepository(db.controlDb, db.strategies);
  const workflowRepo = new WorkflowRepository(db.strategies);
  const auditRepo = new AuditRepository(db.strategies);
  const stateMachine = new StateMachineEngine(db.strategies, db.supportsTransactions);
  const runRepo = new RunRepository(db.strategies, stateMachine, metrics);
  const sseHub = new SseRunStreamHub();

  const scriptRunner = config.SANDBOX_ENABLED
    ? new SandboxedScriptRunner({
        timeoutMs: config.SANDBOX_TIMEOUT_MS,
        maxOldGenerationSizeMb: config.SANDBOX_MAX_HEAP_MB,
        maxOutputBytes: config.SANDBOX_MAX_OUTPUT_BYTES,
      })
    : new SafeJsonScriptRunner();

  const executor = new WorkflowExecutor({
    config,
    logger,
    workflowRepo,
    runRepo,
    auditRepo,
    stateMachine,
    metrics,
    scriptRunner,
  });

  const worker = new WorkflowWorker({
    tenantRepo,
    runRepo,
    executor,
    logger,
    pollIntervalMs: config.WORKER_POLL_INTERVAL_MS,
    leaseMs: config.WORKER_LEASE_MS,
    heartbeatMs: config.WORKER_HEARTBEAT_MS,
  });

  const streamManager = config.CHANGE_STREAMS_ENABLED
    ? new ChangeStreamManager({
        db,
        tenantRepo,
        workflowRepo,
        runRepo,
        sseHub,
        metrics,
        logger,
        onWorkerWake: () => worker.wake(),
      })
    : null;

  worker.start();
  if (streamManager) await streamManager.start();

  const shutdown = async (signal: string) => {
    logger.info({ signal, workerId: worker.workerId }, "Shutting down worker");
    if (streamManager) await streamManager.stop();
    await worker.stop();
    await db.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Failed to start Flowcraft worker:", err);
  process.exit(1);
});
