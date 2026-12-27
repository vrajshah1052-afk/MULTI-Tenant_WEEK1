import crypto from "node:crypto";
import { Router } from "express";
import {
  cancelRunSchema,
  createRunSchema,
  SagaCompensationPolicy,
  stepCallbackSchema,
  type RunStatus,
} from "@flowcraft/shared";
import type { WorkflowRepository } from "../repositories/workflowRepo.js";
import type { RunRepository } from "../repositories/runRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import type { StateMachineEngine } from "../engine/stateMachine.js";
import type { WorkflowExecutor } from "../engine/executor.js";
import type { SseRunStreamHub } from "../engine/sseHub.js";
import type { AppConfig } from "../config.js";
import { validateBody } from "../middleware/validate.js";
import { requireScope } from "../middleware/requireScope.js";
import { AppError } from "../errors.js";

export function createRunsRouter(deps: {
  config: AppConfig;
  workflowRepo: WorkflowRepository;
  runRepo: RunRepository;
  auditRepo: AuditRepository;
  stateMachine: StateMachineEngine;
  executor: WorkflowExecutor;
  sseHub: SseRunStreamHub;
  onWorkerWake: () => void;
}) {
  const router = Router();

  router.get("/", requireScope("runs:read"), async (req, res, next) => {
    try {
      const status = req.query.status ? (String(req.query.status) as RunStatus) : undefined;
      const workflowId = req.query.workflowId ? String(req.query.workflowId) : undefined;
      const triggerType = req.query.triggerType ? String(req.query.triggerType) : undefined;
      const search = req.query.search ? String(req.query.search) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 50;
      const offset = req.query.offset ? Number(req.query.offset) : 0;

      const data = await deps.runRepo.listRuns(req.tenant!, {
        status,
        workflowId,
        triggerType,
        search,
        limit,
        offset,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/",
    requireScope("runs:write"),
    validateBody(createRunSchema),
    async (req, res, next) => {
      try {
        const wf = await deps.workflowRepo.getById(req.tenant!, req.body.workflowId);
        if (!wf) {
          throw new AppError(404, "WORKFLOW_NOT_FOUND", "Workflow not found.");
        }
        const versions = await deps.workflowRepo.listVersions(req.tenant!, wf.id);
        const version = req.body.versionNumber
          ? versions.find((v) => v.versionNumber === req.body.versionNumber)
          : versions[0];
        if (!version) {
          throw new AppError(
            422,
            "NO_PUBLISHED_VERSION",
            "Workflow must have a published version before running."
          );
        }

        const headerIdem = req.header("idempotency-key")?.trim();
        const { run, deduplicated } = await deps.runRepo.createRun({
          tenant: req.tenant!,
          workflowId: wf.id,
          workflowName: wf.name,
          versionId: version.id,
          versionNumber: version.versionNumber,
          graph: version.executionGraph,
          compensationPolicy: wf.compensationPolicy,
          input: req.body.input ?? {},
          trigger: {
            type: "manual",
            apiKeyId: req.apiKey?.id ?? null,
          },
          idempotencyKey: req.body.idempotencyKey ?? headerIdem ?? null,
        });

        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: deduplicated ? "run.deduplicated" : "run.created",
          resourceType: "workflow_run",
          resourceId: run.id,
          metadata: { workflowId: wf.id, versionNumber: version.versionNumber },
          requestId: req.requestId,
        });

        deps.onWorkerWake();
        res.status(deduplicated ? 200 : 201).json({ run, deduplicated });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/:id", requireScope("runs:read"), async (req, res, next) => {
    try {
      const run = await deps.runRepo.getRunById(req.tenant!, req.params.id);
      if (!run) {
        throw new AppError(404, "RUN_NOT_FOUND", "Workflow run not found.");
      }
      const [steps, events, versions] = await Promise.all([
        deps.runRepo.getSteps(req.tenant!, run.id),
        deps.runRepo.getEvents(req.tenant!, run.id),
        deps.workflowRepo.listVersions(req.tenant!, run.workflowId),
      ]);
      const version = versions.find((v) => v.versionNumber === run.versionNumber) ?? null;
      res.json({
        run,
        steps,
        events,
        executionGraph: version?.executionGraph ?? null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/events", requireScope("runs:read"), async (req, res, next) => {
    try {
      const run = await deps.runRepo.getRunById(req.tenant!, req.params.id);
      if (!run) {
        throw new AppError(404, "RUN_NOT_FOUND", "Workflow run not found.");
      }
      const afterSeq = Number(req.query.afterSeq ?? 0) || 0;
      const events = await deps.runRepo.getEvents(req.tenant!, run.id, afterSeq);
      res.json({ events });
    } catch (err) {
      next(err);
    }
  });

  // SSE stream strictly tenant-authorized (Week 3 hook swaps/augments with WebSocket)
  router.get("/:id/stream", requireScope("runs:read"), async (req, res, next) => {
    try {
      const run = await deps.runRepo.getRunById(req.tenant!, req.params.id);
      if (!run) {
        throw new AppError(404, "RUN_NOT_FOUND", "Workflow run not found.");
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      // Send historical replay events first
      const past = await deps.runRepo.getEvents(req.tenant!, run.id);
      for (const ev of past) {
        res.write(`id: ${ev.seq}\nevent: run_event\ndata: ${JSON.stringify(ev)}\n\n`);
      }

      const unsubscribe = deps.sseHub.subscribe(req.tenant!.id, run.id, (ev) => {
        res.write(`id: ${ev.seq}\nevent: run_event\ndata: ${JSON.stringify(ev)}\n\n`);
      });

      const keepAlive = setInterval(() => {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }, 15_000);
      keepAlive.unref();

      req.on("close", () => {
        clearInterval(keepAlive);
        unsubscribe();
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/:id/cancel",
    requireScope("runs:write"),
    validateBody(cancelRunSchema),
    async (req, res, next) => {
      try {
        const run = await deps.runRepo.getRunById(req.tenant!, req.params.id);
        if (!run) {
          throw new AppError(404, "RUN_NOT_FOUND", "Workflow run not found.");
        }
        if (["COMPLETED", "CANCELLED", "COMPENSATED", "COMPENSATION_FAILED"].includes(run.status)) {
          throw new AppError(409, "RUN_TERMINAL", `Run is already terminal (${run.status}).`);
        }

        await deps.runRepo.updateRunFields(req.tenant!, run.id, {
          cancelRequested: true,
        });

        let updatedRun = run;
        if (run.status === "PENDING" || run.status === "WAITING") {
          const versions = await deps.workflowRepo.listVersions(req.tenant!, run.workflowId);
          const v = versions.find((ver) => ver.versionNumber === run.versionNumber);
          if (
            req.body.compensate &&
            run.status === "WAITING" &&
            run.compensationPolicy === SagaCompensationPolicy.BACKWARD_RECOVERY &&
            v
          ) {
            const ft = await deps.stateMachine.transitionRun({
              tenant: req.tenant!,
              runId: run.id,
              from: "WAITING",
              to: "FAILED",
              set: { error: req.body.reason ?? "Cancelled with compensation" },
              eventMessage: "Run cancelled — starting Saga compensation",
            });
            deps.sseHub.publish(req.tenant!.id, run.id, ft.event);
            await deps.executor.runCompensation(req.tenant!, ft.run, v.executionGraph);
            updatedRun = (await deps.runRepo.getRunById(req.tenant!, run.id))!;
          } else {
            const ct = await deps.stateMachine.transitionRun({
              tenant: req.tenant!,
              runId: run.id,
              from: run.status,
              to: "CANCELLED",
              set: { endedAt: new Date().toISOString(), lease: null },
              eventMessage: req.body.reason ?? "Run cancelled by user",
            });
            deps.sseHub.publish(req.tenant!.id, run.id, ct.event);
            updatedRun = ct.run;
          }
        }

        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "run.cancelled",
          resourceType: "workflow_run",
          resourceId: run.id,
          metadata: { reason: req.body.reason, compensate: req.body.compensate },
          requestId: req.requestId,
        });

        res.json({ run: updatedRun });
      } catch (err) {
        next(err);
      }
    }
  );

  // Async step callback endpoint (signed token verification via timingSafeEqual)
  router.post(
    "/:id/steps/:nodeId/callback",
    validateBody(stepCallbackSchema),
    async (req, res, next) => {
      try {
        const run = await deps.runRepo.getRunById(req.tenant!, req.params.id);
        if (!run) {
          throw new AppError(404, "RUN_NOT_FOUND", "Workflow run not found.");
        }
        const step = await deps.runRepo.getStep(req.tenant!, run.id, req.params.nodeId);
        if (!step || !step.callbackTokenHash) {
          throw new AppError(404, "CALLBACK_NOT_EXPECTED", "No pending callback on this step.");
        }

        const suppliedHash = crypto
          .createHmac("sha256", deps.config.OUTBOUND_HMAC_SECRET)
          .update(req.body.token)
          .digest("hex");
        const a = Buffer.from(suppliedHash, "hex");
        const b = Buffer.from(step.callbackTokenHash, "hex");
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          throw new AppError(401, "INVALID_CALLBACK_TOKEN", "Invalid callback signature token.");
        }

        const steps = await deps.runRepo.getSteps(req.tenant!, run.id);
        const maxSeq = Math.max(0, ...steps.map((s) => s.completionSeq ?? 0));

        if (req.body.status === "succeeded") {
          const done = await deps.stateMachine.transitionStep({
            tenant: req.tenant!,
            runId: run.id,
            nodeId: step.nodeId,
            from: "RUNNING",
            to: "SUCCEEDED",
            set: {
              output: req.body.output ?? { callbackReceived: true },
              endedAt: new Date().toISOString(),
              callbackTokenHash: null,
              callbackDeadlineAt: null,
              completionSeq: maxSeq + 1,
            },
            eventMessage: `Async callback succeeded for "${step.label}"`,
          });
          deps.sseHub.publish(req.tenant!.id, run.id, done.event);

          // Move run back to PENDING/RUNNING via wake signal (mark step due)
          if (run.status === "WAITING") {
            const rt = await deps.stateMachine.transitionRun({
              tenant: req.tenant!,
              runId: run.id,
              from: "WAITING",
              to: "RUNNING",
              set: { lease: null },
              eventMessage: "Async callback arrived — resuming workflow execution",
            });
            deps.sseHub.publish(req.tenant!.id, run.id, rt.event);
          }
          deps.onWorkerWake();
        } else {
          const fail = await deps.stateMachine.transitionStep({
            tenant: req.tenant!,
            runId: run.id,
            nodeId: step.nodeId,
            from: "RUNNING",
            to: "FAILED",
            set: {
              error: req.body.error ?? "Async callback reported failure",
              endedAt: new Date().toISOString(),
              callbackTokenHash: null,
              callbackDeadlineAt: null,
            },
            eventMessage: `Async callback failed for "${step.label}"`,
          });
          deps.sseHub.publish(req.tenant!.id, run.id, fail.event);

          const versions = await deps.workflowRepo.listVersions(req.tenant!, run.workflowId);
          const v = versions.find((ver) => ver.versionNumber === run.versionNumber);
          const rf = await deps.stateMachine.transitionRun({
            tenant: req.tenant!,
            runId: run.id,
            from: run.status,
            to: "FAILED",
            set: { error: req.body.error ?? "Async callback failed" },
          });
          deps.sseHub.publish(req.tenant!.id, run.id, rf.event);
          if (v && run.compensationPolicy === SagaCompensationPolicy.BACKWARD_RECOVERY) {
            await deps.executor.runCompensation(req.tenant!, rf.run, v.executionGraph);
          }
        }

        res.json({ accepted: true, runId: run.id, nodeId: step.nodeId });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
