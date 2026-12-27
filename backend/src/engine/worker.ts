import crypto from "node:crypto";
import type { Logger } from "../logger.js";
import type { TenantRepository } from "../repositories/tenantRepo.js";
import type { RunRepository } from "../repositories/runRepo.js";
import type { WorkflowExecutor } from "./executor.js";

/**
 * Lease-based distributed workflow worker.
 * Multiple instances can run concurrently (e.g. `docker compose up --scale worker=3`)
 * with atomic lease claiming ensuring exactly one active executor per run.
 */
export class WorkflowWorker {
  public readonly workerId: string;
  private readonly tenantRepo: TenantRepository;
  private readonly runRepo: RunRepository;
  private readonly executor: WorkflowExecutor;
  private readonly logger: Logger;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly heartbeatMs: number;
  private running = false;
  private ticking = false;
  private timer: NodeJS.Timeout | null = null;
  private wakePending = false;

  constructor(deps: {
    workerId?: string;
    tenantRepo: TenantRepository;
    runRepo: RunRepository;
    executor: WorkflowExecutor;
    logger: Logger;
    pollIntervalMs: number;
    leaseMs: number;
    heartbeatMs: number;
  }) {
    this.workerId = deps.workerId ?? `wrk_${crypto.randomBytes(4).toString("hex")}`;
    this.tenantRepo = deps.tenantRepo;
    this.runRepo = deps.runRepo;
    this.executor = deps.executor;
    this.logger = deps.logger;
    this.pollIntervalMs = deps.pollIntervalMs;
    this.leaseMs = deps.leaseMs;
    this.heartbeatMs = deps.heartbeatMs;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.info({ workerId: this.workerId }, "Workflow worker started");
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timer.unref();
    void this.tick();
  }

  wake(): void {
    if (!this.running) return;
    if (this.ticking) {
      this.wakePending = true;
      return;
    }
    void this.tick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.info({ workerId: this.workerId }, "Workflow worker stopped gracefully");
  }

  /**
   * Claims and executes at most one runnable/resumable run across all active tenants.
   * Exposed publicly for deterministic unit/resilience testing.
   */
  async runOnce(): Promise<boolean> {
    const tenants = await this.tenantRepo.list();
    for (const tenant of tenants) {
      if (tenant.status !== "active") continue;

      const claimed =
        (await this.runRepo.claimRunLease(tenant, this.workerId, this.leaseMs)) ??
        (await this.runRepo.claimWaitingDueRun(tenant, this.workerId, this.leaseMs));

      if (!claimed) continue;

      const heartbeat = setInterval(() => {
        void this.runRepo.renewLease(tenant, claimed.id, this.workerId, this.leaseMs);
      }, this.heartbeatMs);
      heartbeat.unref();

      try {
        await this.executor.executeRun(tenant, claimed);
      } catch (err) {
        this.logger.error(
          { err, runId: claimed.id, tenantId: tenant.id, workerId: this.workerId },
          "Worker execution error"
        );
      } finally {
        clearInterval(heartbeat);
        await this.runRepo.releaseLease(tenant, claimed.id, this.workerId).catch(() => undefined);
      }
      return true;
    }
    return false;
  }

  private async tick(): Promise<void> {
    if (!this.running || this.ticking) return;
    this.ticking = true;
    try {
      let processed = 0;
      while (this.running && processed < 10) {
        const didWork = await this.runOnce();
        if (!didWork) break;
        processed++;
      }
    } finally {
      this.ticking = false;
      if (this.wakePending && this.running) {
        this.wakePending = false;
        void this.tick();
      }
    }
  }
}
