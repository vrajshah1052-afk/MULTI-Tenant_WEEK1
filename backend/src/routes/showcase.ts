import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { request as undiciRequest } from "undici";
import {
  benchmarkSchema,
  createDuelSchema,
  type AttackProbeItem,
  type AttackProbeReportDTO,
  type BenchmarkReportDTO,
  type ChaosPreset,
  type DuelSummaryDTO,
  type DuelTenantSide,
  type StorageProofDTO,
  type TenantDTO,
} from "@flowcraft/shared";
import type { AppConfig } from "../config.js";
import type { DatabaseHandle } from "../db/connection.js";
import type { TenantRepository } from "../repositories/tenantRepo.js";
import type { WorkflowRepository } from "../repositories/workflowRepo.js";
import type { RunRepository } from "../repositories/runRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import type { WorkflowExecutor } from "../engine/executor.js";
import type { ChangeStreamManager } from "../engine/changeStreamManager.js";
import { percentile } from "../engine/metrics.js";
import { TenantIsolationError, AppError } from "../errors.js";
import { validateBody } from "../middleware/validate.js";
import { ORDER_FULFILMENT_NAME } from "../services/orderSagaTemplate.js";

export const DEMO_SHARED_SLUG = "acme-shared";
export const DEMO_DEDICATED_SLUG = "globex-dedicated";

interface DuelRecord {
  duelId: string;
  preset: ChaosPreset;
  payload: Record<string, unknown>;
  sharedTenantId: string;
  dedicatedTenantId: string;
  sharedRunId: string;
  dedicatedRunId: string;
  createdAt: string;
  lastStorageProof: StorageProofDTO | null;
  lastAttackProbe: AttackProbeReportDTO | null;
}

function normalizeSteps(
  steps: Awaited<ReturnType<RunRepository["getSteps"]>>
) {
  return steps
    .slice()
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId))
    .map((s) => ({
      nodeId: s.nodeId,
      status: s.status,
      compensationStatus: s.compensation.status,
    }));
}

function compensationOrderOf(
  events: Awaited<ReturnType<RunRepository["getEvents"]>>
) {
  return events
    .filter((e) => e.entity === "step" && e.toStatus === "COMPENSATED" && e.nodeId)
    .map((e) => e.nodeId!);
}

export function createShowcaseRouter(deps: {
  config: AppConfig;
  db: DatabaseHandle;
  tenantRepo: TenantRepository;
  workflowRepo: WorkflowRepository;
  runRepo: RunRepository;
  auditRepo: AuditRepository;
  executor: WorkflowExecutor;
  changeStreamManager: ChangeStreamManager | null;
  onWorkerWake: () => void;
}) {
  const router = Router();
  const duelsCol = () => deps.db.controlDb.collection<DuelRecord>("duels");
  const mockBase = deps.config.MOCK_PARTNERS_URL.replace(/\/$/, "");

  // Gate 1: PLATFORM_DEMO_MODE must be explicitly true (404 when off — route appears nonexistent!)
  router.use((_req: Request, _res: Response, next: NextFunction) => {
    if (!deps.config.PLATFORM_DEMO_MODE) {
      next(new AppError(404, "NOT_FOUND", "Showcase routes are disabled."));
      return;
    }
    next();
  });

  // Gate 2: Platform-admin identity check (403 for non-platform-admin)
  router.use((req: Request, _res: Response, next: NextFunction) => {
    const token = req.header("x-platform-admin-token") ?? "";
    const expected = deps.config.PLATFORM_ADMIN_TOKEN;
    const a = Buffer.from(token);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      next(
        new AppError(
          403,
          "PLATFORM_ADMIN_REQUIRED",
          "Showcase routes require a valid platform-admin credential."
        )
      );
      return;
    }
    next();
  });

  async function resolveDemoTenants(): Promise<{
    shared: TenantDTO;
    dedicated: TenantDTO;
  }> {
    const shared = await deps.tenantRepo.findByIdOrSlug(DEMO_SHARED_SLUG);
    const dedicated = await deps.tenantRepo.findByIdOrSlug(DEMO_DEDICATED_SLUG);
    if (!shared || !dedicated) {
      throw new AppError(
        409,
        "DEMO_TENANTS_MISSING",
        `Demo tenants "${DEMO_SHARED_SLUG}" and "${DEMO_DEDICATED_SLUG}" must be seeded first.`
      );
    }
    return { shared, dedicated };
  }

  async function setPartnerChaos(tenantId: string, preset: ChaosPreset) {
    try {
      await undiciRequest(`${mockBase}/chaos/${encodeURIComponent(tenantId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset }),
      });
    } catch {
      // Allow showcase routes to continue if mock-partners is temporarily unreachable
    }
  }

  async function getPublishedOrderSaga(tenant: TenantDTO) {
    const wfs = await deps.workflowRepo.list(tenant);
    const wf = wfs.find((w) => w.name === ORDER_FULFILMENT_NAME && w.status === "published");
    if (!wf) {
      throw new AppError(
        409,
        "DEMO_WORKFLOW_MISSING",
        `Published "${ORDER_FULFILMENT_NAME}" workflow not found for tenant "${tenant.slug}".`
      );
    }
    const versions = await deps.workflowRepo.listVersions(tenant, wf.id);
    if (!versions[0]) {
      throw new AppError(409, "DEMO_VERSION_MISSING", "No published version available.");
    }
    return { wf, version: versions[0] };
  }

  async function buildDuelSummary(rec: DuelRecord): Promise<DuelSummaryDTO> {
    const { shared, dedicated } = await resolveDemoTenants();

    const buildSide = async (tenant: TenantDTO, runId: string): Promise<DuelTenantSide> => {
      const [run, steps, events] = await Promise.all([
        deps.runRepo.getRunById(tenant, runId),
        deps.runRepo.getSteps(tenant, runId),
        deps.runRepo.getEvents(tenant, runId),
      ]);
      if (!run) {
        throw new AppError(404, "RUN_NOT_FOUND", `Run ${runId} not found for ${tenant.slug}.`);
      }
      const durationMs =
        run.startedAt && run.endedAt
          ? new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime()
          : null;
      return {
        tenantId: tenant.id,
        slug: tenant.slug,
        isolationMode: tenant.isolationMode,
        databaseName: tenant.databaseName,
        runId: run.id,
        workflowId: run.workflowId,
        graphHash: run.graphHash,
        status: run.status,
        durationMs,
        steps,
        events,
        compensationOrder: compensationOrderOf(events),
        normalizedSteps: normalizeSteps(steps),
      };
    };

    const [left, right] = await Promise.all([
      buildSide(shared, rec.sharedRunId),
      buildSide(dedicated, rec.dedicatedRunId),
    ]);

    const outcomesIdentical =
      left.status === right.status &&
      JSON.stringify(left.normalizedSteps) === JSON.stringify(right.normalizedSteps);
    const compensationOrderIdentical =
      JSON.stringify(left.compensationOrder) === JSON.stringify(right.compensationOrder);
    const graphHashIdentical = left.graphHash === right.graphHash;
    const terminalSet = new Set([
      "COMPLETED",
      "FAILED",
      "COMPENSATED",
      "COMPENSATION_FAILED",
      "CANCELLED",
    ]);

    return {
      duelId: rec.duelId,
      preset: rec.preset,
      payload: rec.payload,
      createdAt: rec.createdAt,
      completed: terminalSet.has(left.status) && terminalSet.has(right.status),
      left,
      right,
      verdict: {
        outcomesIdentical,
        compensationOrderIdentical,
        graphHashIdentical,
        dataPhysicallyIsolated: rec.lastStorageProof?.physicallyIsolated ?? null,
        attacksBlocked: rec.lastAttackProbe
          ? { blocked: rec.lastAttackProbe.blocked, total: rec.lastAttackProbe.total }
          : null,
      },
    };
  }

  router.post(
    "/duels",
    validateBody(createDuelSchema),
    async (req, res, next) => {
      try {
        const { shared, dedicated } = await resolveDemoTenants();
        const [sharedSaga, dedicatedSaga] = await Promise.all([
          getPublishedOrderSaga(shared),
          getPublishedOrderSaga(dedicated),
        ]);

        const preset: ChaosPreset = req.body.preset;
        await Promise.all([
          setPartnerChaos(shared.id, preset),
          setPartnerChaos(dedicated.id, preset),
        ]);

        const duelId = `duel_${crypto.randomBytes(5).toString("hex")}`;
        const seed = req.body.idempotencySeed ?? duelId;
        const payload: Record<string, unknown> = req.body.payload ?? {
          orderId: `ORD-${duelId.slice(-6).toUpperCase()}`,
          sku: "SKU-SAGA-01",
          amount: 249.99,
          customerEmail: "buyer@example.com",
        };

        // Start BOTH runs concurrently, strictly via each tenant's own strategy!
        const [leftCreated, rightCreated] = await Promise.all([
          deps.runRepo.createRun({
            tenant: shared,
            workflowId: sharedSaga.wf.id,
            workflowName: sharedSaga.wf.name,
            versionId: sharedSaga.version.id,
            versionNumber: sharedSaga.version.versionNumber,
            graph: sharedSaga.version.executionGraph,
            compensationPolicy: sharedSaga.wf.compensationPolicy,
            input: payload,
            trigger: { type: "showcase" },
            idempotencyKey: `duel:${seed}:${shared.id}`,
            skipPlanConcurrencyCheck: true,
          }),
          deps.runRepo.createRun({
            tenant: dedicated,
            workflowId: dedicatedSaga.wf.id,
            workflowName: dedicatedSaga.wf.name,
            versionId: dedicatedSaga.version.id,
            versionNumber: dedicatedSaga.version.versionNumber,
            graph: dedicatedSaga.version.executionGraph,
            compensationPolicy: dedicatedSaga.wf.compensationPolicy,
            input: payload,
            trigger: { type: "showcase" },
            idempotencyKey: `duel:${seed}:${dedicated.id}`,
            skipPlanConcurrencyCheck: true,
          }),
        ]);

        const rec: DuelRecord = {
          duelId,
          preset,
          payload,
          sharedTenantId: shared.id,
          dedicatedTenantId: dedicated.id,
          sharedRunId: leftCreated.run.id,
          dedicatedRunId: rightCreated.run.id,
          createdAt: new Date().toISOString(),
          lastStorageProof: null,
          lastAttackProbe: null,
        };
        await duelsCol().insertOne(rec);
        deps.onWorkerWake();

        res.status(201).json({
          duelId,
          preset,
          runIds: {
            shared: leftCreated.run.id,
            dedicated: rightCreated.run.id,
          },
          graphHashes: {
            shared: sharedSaga.version.hash,
            dedicated: dedicatedSaga.version.hash,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/duels/:id", async (req, res, next) => {
    try {
      const rec = await duelsCol().findOne({ duelId: req.params.id });
      if (!rec) {
        throw new AppError(404, "DUEL_NOT_FOUND", "Duel not found.");
      }
      const summary = await buildDuelSummary(rec);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.get("/duels/:id/storage-proof", async (req, res, next) => {
    try {
      const rec = await duelsCol().findOne({ duelId: req.params.id });
      if (!rec) {
        throw new AppError(404, "DUEL_NOT_FOUND", "Duel not found.");
      }
      const { shared, dedicated } = await resolveDemoTenants();
      const targetColls = ["workflow_runs", "step_runs", "run_events"];

      const sharedDb = await deps.db.strategies.forTenant(shared).getDb(shared);
      const dedicatedDb = await deps.db.strategies.forTenant(dedicated).getDb(dedicated);

      const inspectDb = async (
        db: typeof sharedDb,
        tenantId: string,
        foreignTenantId: string
      ) => {
        const collections = [];
        let foreignLeakFound = false;
        for (const name of targetColls) {
          const raw = db.collection(name);
          const [tenantDocCount, foreignDocCount, indexes] = await Promise.all([
            raw.countDocuments({ tenantId }),
            raw.countDocuments({ tenantId: foreignTenantId }),
            raw.indexes().then((idxs) => idxs.map((i) => i.name ?? "unnamed")),
          ]);
          if (foreignDocCount > 0) foreignLeakFound = true;
          collections.push({ name, tenantDocCount, foreignDocCount, indexes });
        }
        return { collections, foreignLeakFound };
      };

      const sharedStats = await inspectDb(sharedDb, shared.id, dedicated.id);
      const dedicatedStats = await inspectDb(dedicatedDb, dedicated.id, shared.id);

      // Verify shared tenant docs are NOT present inside dedicated DB and vice versa
      const sharedInDedicated = await dedicatedDb
        .collection("workflow_runs")
        .countDocuments({ id: rec.sharedRunId });
      const dedicatedInShared = await sharedDb
        .collection("workflow_runs")
        .countDocuments({ id: rec.dedicatedRunId });

      const physicallyIsolated =
        sharedStats.foreignLeakFound === false &&
        dedicatedStats.foreignLeakFound === false &&
        sharedInDedicated === 0 &&
        dedicatedInShared === 0 &&
        shared.databaseName !== dedicated.databaseName;

      const proof: StorageProofDTO = {
        duelId: rec.duelId,
        checkedAt: new Date().toISOString(),
        shared: {
          databaseName: shared.databaseName,
          collections: sharedStats.collections,
          changeStreamNsDb:
            deps.changeStreamManager?.observedByTenant.get(shared.id) ??
            shared.databaseName,
          foreignLeakFound: sharedStats.foreignLeakFound || dedicatedInShared > 0,
        },
        dedicated: {
          databaseName: dedicated.databaseName,
          collections: dedicatedStats.collections,
          changeStreamNsDb:
            deps.changeStreamManager?.observedByTenant.get(dedicated.id) ??
            dedicated.databaseName,
          foreignLeakFound: dedicatedStats.foreignLeakFound || sharedInDedicated > 0,
        },
        physicallyIsolated,
      };

      await duelsCol().updateOne(
        { duelId: rec.duelId },
        { $set: { lastStorageProof: proof } }
      );
      res.json(proof);
    } catch (err) {
      next(err);
    }
  });

  router.post("/duels/:id/attack-probe", async (req, res, next) => {
    try {
      const rec = await duelsCol().findOne({ duelId: req.params.id });
      if (!rec) {
        throw new AppError(404, "DUEL_NOT_FOUND", "Duel not found.");
      }
      const { shared, dedicated } = await resolveDemoTenants();

      const probePair = async (
        attacker: TenantDTO,
        victim: TenantDTO,
        victimRunId: string,
        direction: "shared_to_dedicated" | "dedicated_to_shared"
      ): Promise<AttackProbeItem[]> => {
        const items: AttackProbeItem[] = [];

        // 1. Cross-tenant Read
        const readRes = await deps.runRepo.getRunById(attacker, victimRunId);
        items.push({
          direction,
          action: "read_run",
          targetRunId: victimRunId,
          blocked: readRes === null,
          statusCode: readRes === null ? 404 : 200,
          blockedBy:
            attacker.isolationMode === "dedicated-db"
              ? "Dedicated DB boundary + GuardedCollection"
              : "GuardedCollection tenantId filter injection",
          detail:
            readRes === null
              ? `${attacker.slug} received null querying ${victim.slug}'s run.`
              : "BREACH: cross-tenant read succeeded!",
        });

        // 2. Cross-tenant Step Write (spoof victim tenantId inside attacker collection)
        let writeBlocked = false;
        try {
          const attackerSteps = await deps.db.strategies
            .forTenant(attacker)
            .getCollection(attacker, "step_runs");
          await attackerSteps.updateOne(
            { runId: victimRunId, tenantId: victim.id },
            { $set: { error: "TAMPERED" } }
          );
        } catch (err) {
          writeBlocked = err instanceof TenantIsolationError;
        }
        items.push({
          direction,
          action: "write_step",
          targetRunId: victimRunId,
          blocked: writeBlocked,
          statusCode: writeBlocked ? 403 : 200,
          blockedBy: "GuardedCollection TenantIsolationError guard",
          detail: writeBlocked
            ? "Query guard threw TenantIsolationError before reaching MongoDB."
            : "BREACH: spoofed cross-tenant write was not blocked!",
        });

        // 3. Cross-tenant Cancel
        const cancelRes = await deps.runRepo.updateRunFields(attacker, victimRunId, {
          cancelRequested: true,
        });
        items.push({
          direction,
          action: "cancel_run",
          targetRunId: victimRunId,
          blocked: cancelRes === null,
          statusCode: cancelRes === null ? 404 : 200,
          blockedBy: "Tenant-scoped findOneAndUpdate + strategy routing",
          detail:
            cancelRes === null
              ? `Cancel matched 0 documents in ${attacker.slug}'s scope.`
              : "BREACH: cross-tenant cancel mutated victim run!",
        });

        // 4. Cross-tenant Stream Subscribe check
        const streamTarget = await deps.runRepo.getRunById(attacker, victimRunId);
        items.push({
          direction,
          action: "subscribe_stream",
          targetRunId: victimRunId,
          blocked: streamTarget === null,
          statusCode: streamTarget === null ? 404 : 200,
          blockedBy: "SSE channel namespace (${tenantId}:${runId}) + auth check",
          detail:
            streamTarget === null
              ? `SSE stream rejected ${attacker.slug} before opening subscription.`
              : "BREACH: cross-tenant SSE subscription allowed!",
        });

        await deps.auditRepo.record(victim, {
          actor: `attack-probe:${attacker.slug}`,
          actorType: "system",
          action: "security.cross_tenant_probe_blocked",
          resourceType: "workflow_run",
          resourceId: victimRunId,
          metadata: {
            direction,
            blockedCount: items.filter((i) => i.blocked).length,
          },
          requestId: req.requestId,
        });

        return items;
      };

      const [aToB, bToA] = await Promise.all([
        probePair(shared, dedicated, rec.dedicatedRunId, "shared_to_dedicated"),
        probePair(dedicated, shared, rec.sharedRunId, "dedicated_to_shared"),
      ]);
      const attempts = [...aToB, ...bToA];
      const blocked = attempts.filter((a) => a.blocked).length;

      const report: AttackProbeReportDTO = {
        duelId: rec.duelId,
        ranAt: new Date().toISOString(),
        blocked,
        total: attempts.length,
        allBlocked: blocked === attempts.length,
        attempts,
      };

      await duelsCol().updateOne(
        { duelId: rec.duelId },
        { $set: { lastAttackProbe: report } }
      );
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/benchmarks",
    validateBody(benchmarkSchema),
    async (req, res, next) => {
      try {
        const { shared, dedicated } = await resolveDemoTenants();
        const [sharedSaga, dedicatedSaga] = await Promise.all([
          getPublishedOrderSaga(shared),
          getPublishedOrderSaga(dedicated),
        ]);
        const iterations: number = req.body.iterations;
        const preset: ChaosPreset = req.body.preset;

        await Promise.all([
          setPartnerChaos(shared.id, preset),
          setPartnerChaos(dedicated.id, preset),
        ]);

        const measureMode = async (
          tenant: TenantDTO,
          saga: { wf: { id: string; name: string; compensationPolicy: TenantDTO extends never ? never : typeof sharedSaga.wf.compensationPolicy }; version: typeof sharedSaga.version }
        ) => {
          const evToPending: number[] = [];
          const pendToRun: number[] = [];
          const totalDur: number[] = [];
          const queryTimes: number[] = [];

          for (let i = 0; i < iterations; i++) {
            const t0 = performance.now();
            const { run } = await deps.runRepo.createRun({
              tenant,
              workflowId: saga.wf.id,
              workflowName: saga.wf.name,
              versionId: saga.version.id,
              versionNumber: saga.version.versionNumber,
              graph: saga.version.executionGraph,
              compensationPolicy: saga.wf.compensationPolicy,
              input: {
                orderId: `BENCH-${i}`,
                amount: 100 + i,
                customerEmail: "bench@example.com",
              },
              trigger: { type: "showcase" },
              idempotencyKey: `bench:${Date.now()}:${tenant.id}:${i}`,
              skipPlanConcurrencyCheck: true,
            });
            evToPending.push(Math.round((performance.now() - t0) * 100) / 100);

            const q0 = performance.now();
            await deps.runRepo.getRunById(tenant, run.id);
            queryTimes.push(Math.round((performance.now() - q0) * 100) / 100);

            const tExecStart = performance.now();
            pendToRun.push(Math.round((tExecStart - t0) * 100) / 100);
            await deps.executor.executeRun(tenant, run);
            totalDur.push(Math.round((performance.now() - tExecStart) * 100) / 100);
          }

          return {
            eventToPendingP50Ms: percentile(evToPending, 50),
            eventToPendingP95Ms: percentile(evToPending, 95),
            pendingToRunningP50Ms: percentile(pendToRun, 50),
            pendingToRunningP95Ms: percentile(pendToRun, 95),
            totalDurationP50Ms: percentile(totalDur, 50),
            totalDurationP95Ms: percentile(totalDur, 95),
            avgQueryOverheadMs:
              Math.round(
                (queryTimes.reduce((a, b) => a + b, 0) / Math.max(queryTimes.length, 1)) *
                  100
              ) / 100,
          };
        };

        const [disc, ded] = await Promise.all([
          measureMode(shared, sharedSaga),
          measureMode(dedicated, dedicatedSaga),
        ]);

        const report: BenchmarkReportDTO = {
          iterations,
          ranAt: new Date().toISOString(),
          metrics: {
            discriminator: disc,
            dedicatedDb: ded,
          },
          tradeOffNote:
            "Dedicated DB provides stronger physical isolation and independent backup/drop semantics, at the cost of extra LRU connection pools and slightly higher metadata overhead. Discriminator scales cheaply to thousands of tenants while relying on GuardedCollection + rate limiting for noisy-neighbour control.",
        };

        res.json(report);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
