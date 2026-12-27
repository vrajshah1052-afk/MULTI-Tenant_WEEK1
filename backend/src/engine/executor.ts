import crypto from "node:crypto";
import {
  computeBackoffDelayMs,
  DEFAULT_RETRY_POLICY,
  SagaCompensationPolicy,
  validateWorkflowGraph,
  type ConditionNodeData,
  type DelayTaskConfig,
  type ExecutionGraph,
  type FlowNode,
  type HttpTaskConfig,
  type NotifyTaskConfig,
  type RetryPolicy,
  type StepRunDTO,
  type TaskNodeData,
  type TenantDTO,
  type TransformTaskConfig,
  type WorkflowRunDTO,
} from "@flowcraft/shared";
import type { Logger } from "../logger.js";
import type { AppConfig } from "../config.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import type { RunRepository } from "../repositories/runRepo.js";
import type { WorkflowRepository } from "../repositories/workflowRepo.js";
import {
  evaluateConditionSafe,
  resolveTemplateString,
} from "./safeEval.js";
import { SafeJsonScriptRunner, type ScriptRunner } from "./scriptRunner.js";
import { executeSignedHttpRequest, StepHttpError } from "./httpExecutor.js";
import type { StateMachineEngine } from "./stateMachine.js";
import type { EngineMetrics } from "./metrics.js";

export class WorkflowExecutor {
  private readonly config: AppConfig;
  private readonly logger: Logger;
  private readonly workflowRepo: WorkflowRepository;
  private readonly runRepo: RunRepository;
  private readonly auditRepo: AuditRepository;
  private readonly stateMachine: StateMachineEngine;
  private readonly metrics: EngineMetrics;
  private readonly scriptRunner: ScriptRunner;
  private readonly onEventPublished?: (tenantId: string, runId: string, ev: unknown) => void;

  constructor(deps: {
    config: AppConfig;
    logger: Logger;
    workflowRepo: WorkflowRepository;
    runRepo: RunRepository;
    auditRepo: AuditRepository;
    stateMachine: StateMachineEngine;
    metrics: EngineMetrics;
    scriptRunner?: ScriptRunner;
    onEventPublished?: (tenantId: string, runId: string, ev: unknown) => void;
  }) {
    this.config = deps.config;
    this.logger = deps.logger;
    this.workflowRepo = deps.workflowRepo;
    this.runRepo = deps.runRepo;
    this.auditRepo = deps.auditRepo;
    this.stateMachine = deps.stateMachine;
    this.metrics = deps.metrics;
    this.scriptRunner = deps.scriptRunner ?? new SafeJsonScriptRunner();
    this.onEventPublished = deps.onEventPublished;
  }

  private emit(tenantId: string, runId: string, ev: unknown) {
    this.onEventPublished?.(tenantId, runId, ev);
  }

  private retryPolicyFor(node: FlowNode): RetryPolicy {
    const d = node.data as TaskNodeData;
    return {
      maxAttempts: Math.max(1, d.retryPolicy?.maxAttempts ?? (d.retries ?? 0) + 1),
      baseDelayMs: d.retryPolicy?.baseDelayMs ?? Math.max(100, d.retryBackoffMs ?? 250),
      factor: d.retryPolicy?.factor ?? 2,
      maxDelayMs: d.retryPolicy?.maxDelayMs ?? 10_000,
      jitter: d.retryPolicy?.jitter ?? true,
    };
  }

  private buildTemplateContext(
    run: WorkflowRunDTO,
    stepsMap: Map<string, StepRunDTO>
  ): Record<string, unknown> {
    const steps: Record<string, { output: Record<string, unknown> | null; input: Record<string, unknown> | null }> = {};
    for (const [nodeId, s] of stepsMap.entries()) {
      steps[nodeId] = { output: s.output, input: s.input };
    }
    return {
      input: run.input,
      tenantId: run.tenantId,
      runId: run.id,
      workflowId: run.workflowId,
      steps,
    };
  }

  async executeRun(tenant: TenantDTO, initialRun: WorkflowRunDTO): Promise<void> {
    let run = initialRun;

    // Fetch immutable version graph & verify hash
    const versions = await this.workflowRepo.listVersions(tenant, run.workflowId);
    const versionDoc = versions.find((v) => v.versionNumber === run.versionNumber);
    if (!versionDoc) {
      await this.failRunAndMaybeCompensate(
        tenant,
        run,
        null,
        `Published version v${run.versionNumber} not found`
      );
      return;
    }

    const graph: ExecutionGraph = versionDoc.executionGraph;
    // Re-verify deterministic hash before executing
    const recheck = validateWorkflowGraph({ nodes: graph.nodes, edges: graph.edges });
    if (!recheck.valid || !recheck.executionGraph || recheck.executionGraph.hash !== run.graphHash) {
      this.logger.warn(
        { runId: run.id, expected: run.graphHash, got: recheck.executionGraph?.hash },
        "Execution graph hash mismatch"
      );
      await this.failRunAndMaybeCompensate(
        tenant,
        run,
        graph,
        "Execution graph integrity check failed (hash mismatch)"
      );
      return;
    }

    // If resuming COMPENSATING after worker crash, jump straight to compensation loop
    if (run.status === "COMPENSATING") {
      await this.runCompensation(tenant, run, graph);
      return;
    }

    // Transition PENDING/WAITING -> RUNNING
    if (run.status === "PENDING") {
      const createdMs = new Date(run.createdAt).getTime();
      this.metrics.pendingToRunning.push(Math.max(0, Date.now() - createdMs));
      const t = await this.stateMachine.transitionRun({
        tenant,
        runId: run.id,
        from: "PENDING",
        to: "RUNNING",
        set: { startedAt: new Date().toISOString() },
        eventMessage: "Worker claimed run and started execution",
      });
      run = t.run;
      this.emit(tenant.id, run.id, t.event);
    } else if (run.status === "WAITING") {
      const t = await this.stateMachine.transitionRun({
        tenant,
        runId: run.id,
        from: "WAITING",
        to: "RUNNING",
        eventMessage: "Resuming run after timer/callback wakeup",
      });
      run = t.run;
      this.emit(tenant.id, run.id, t.event);
    }

    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const incomingEdges = new Map<string, typeof graph.edges>();
    for (const n of graph.nodes) incomingEdges.set(n.id, []);
    for (const e of graph.edges) incomingEdges.get(e.target)?.push(e);

    const steps = await this.runRepo.getSteps(tenant, run.id);
    const stepsMap = new Map(steps.map((s) => [s.nodeId, s]));
    let completionCounter = Math.max(
      0,
      ...steps.map((s) => s.completionSeq ?? 0)
    );

    // Track chosen branches from completed Condition nodes
    const branchDecisions = new Map<string, "true" | "false">();
    for (const s of steps) {
      if (s.type === "condition" && s.status === "SUCCEEDED" && s.output) {
        const b = s.output.branch === "true" ? "true" : "false";
        branchDecisions.set(s.nodeId, b);
      }
    }

    // Check for expired async callback deadlines before walking layers
    const nowIso = new Date().toISOString();
    for (const s of stepsMap.values()) {
      if (s.status === "RUNNING" && s.callbackDeadlineAt && s.callbackDeadlineAt <= nowIso) {
        const ft = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: s.nodeId,
          from: "RUNNING",
          to: "FAILED",
          set: {
            endedAt: nowIso,
            error: "Async callback timed out before response arrived",
            callbackDeadlineAt: null,
          },
          eventMessage: `Async callback timeout on "${s.label}"`,
        });
        stepsMap.set(s.nodeId, ft.step);
        this.emit(tenant.id, run.id, ft.event);
        await this.failRunAndMaybeCompensate(
          tenant,
          run,
          graph,
          `Step "${s.label}" callback timed out`
        );
        return;
      }
    }

    // Walk parallelLayers strictly in topological order
    for (const layer of graph.parallelLayers) {
      // Cooperative cancellation check before each layer
      const freshRun = await this.runRepo.getRunById(tenant, run.id);
      if (freshRun?.cancelRequested) {
        await this.handleCancellation(tenant, freshRun, graph);
        return;
      }

      const layerNodes = layer
        .map((id) => nodeMap.get(id)!)
        .filter(Boolean);

      // Process nodes in layer concurrently up to WORKER_CONCURRENCY
      let layerOutcome: "continue" | "waiting" | "failed" = "continue";
      let failureMessage = "";

      const chunkSize = Math.max(1, this.config.WORKER_CONCURRENCY);
      for (let i = 0; i < layerNodes.length; i += chunkSize) {
        const batch = layerNodes.slice(i, i + chunkSize);
        const results = await Promise.all(
          batch.map(async (node) => {
            const step = stepsMap.get(node.id)!;
            if (step.status === "SUCCEEDED" || step.status === "SKIPPED") {
              return { status: "done" as const };
            }

            // Determine whether any incoming edge allows execution (joins + conditions)
            const inc = incomingEdges.get(node.id) ?? [];
            if (inc.length > 0) {
              const activeIncoming = inc.filter((e) => {
                const srcStep = stepsMap.get(e.source);
                if (!srcStep || srcStep.status === "SKIPPED") return false;
                if (e.sourceHandle === "true" || e.sourceHandle === "false") {
                  return branchDecisions.get(e.source) === e.sourceHandle;
                }
                return srcStep.status === "SUCCEEDED";
              });
              if (activeIncoming.length === 0) {
                const sk = await this.stateMachine.transitionStep({
                  tenant,
                  runId: run.id,
                  nodeId: node.id,
                  from: step.status,
                  to: "SKIPPED",
                  set: { endedAt: new Date().toISOString() },
                  eventMessage: `Skipped "${step.label}" (branch not taken)`,
                });
                stepsMap.set(node.id, sk.step);
                this.emit(tenant.id, run.id, sk.event);
                return { status: "done" as const };
              }
            }

            const execRes = await this.executeSingleNode(
              tenant,
              run,
              node,
              step,
              stepsMap,
              () => ++completionCounter
            );
            if (execRes.updatedStep) {
              stepsMap.set(node.id, execRes.updatedStep);
            }
            if (execRes.branch) {
              branchDecisions.set(node.id, execRes.branch);
            }
            return execRes;
          })
        );

        for (const r of results) {
          if (r.status === "failed") {
            layerOutcome = "failed";
            failureMessage = r.error ?? "Step execution failed";
          } else if (r.status === "waiting" && layerOutcome !== "failed") {
            layerOutcome = "waiting";
          }
        }

        if (layerOutcome === "failed") break;
      }

      if (layerOutcome === "failed") {
        await this.failRunAndMaybeCompensate(tenant, run, graph, failureMessage);
        return;
      }
      if (layerOutcome === "waiting") {
        await this.stateMachine.transitionRun({
          tenant,
          runId: run.id,
          from: "RUNNING",
          to: "WAITING",
          set: { lease: null },
          eventMessage: "Run paused awaiting retry timer, delay, or async callback",
        });
        return;
      }
    }

    // All layers completed! Aggregate context output from succeeded End node(s)
    const contextMap: Record<string, unknown> = {};
    let finalOutput: Record<string, unknown> = {};
    for (const s of stepsMap.values()) {
      if (s.output) contextMap[s.nodeId] = s.output;
      if (s.type === "end" && s.status === "SUCCEEDED" && s.output) {
        finalOutput = s.output;
      }
    }

    const endedAt = new Date().toISOString();
    const done = await this.stateMachine.transitionRun({
      tenant,
      runId: run.id,
      from: "RUNNING",
      to: "COMPLETED",
      set: {
        output: finalOutput,
        context: contextMap,
        endedAt,
        lease: null,
      },
      eventMessage: "Workflow run completed successfully",
    });
    this.emit(tenant.id, run.id, done.event);
    this.metrics.totalRunsCompleted++;
    if (run.startedAt) {
      this.metrics.totalRunDuration.push(
        new Date(endedAt).getTime() - new Date(run.startedAt).getTime()
      );
    }
  }

  private async executeSingleNode(
    tenant: TenantDTO,
    run: WorkflowRunDTO,
    node: FlowNode,
    step: StepRunDTO,
    stepsMap: Map<string, StepRunDTO>,
    nextSeq: () => number
  ): Promise<{
    status: "done" | "waiting" | "failed";
    updatedStep?: StepRunDTO;
    branch?: "true" | "false";
    error?: string;
  }> {
    const nowIso = new Date().toISOString();
    const ctx = this.buildTemplateContext(run, stepsMap);

    // Handle persisted DELAY step wake-up
    if (node.type === "task" && (node.data as TaskNodeData).taskKind === "delay") {
      const cfg = (node.data as TaskNodeData).config as DelayTaskConfig;
      if (step.status === "SCHEDULED" && step.nextAttemptAt) {
        if (step.nextAttemptAt > nowIso) {
          return { status: "waiting", updatedStep: step };
        }
        // Delay elapsed -> run & complete!
        const started = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "SCHEDULED",
          to: "RUNNING",
          set: { attempt: step.attempt + 1, nextAttemptAt: null },
        });
        this.emit(tenant.id, run.id, started.event);
        const done = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "RUNNING",
          to: "SUCCEEDED",
          set: {
            output: { delayedMs: cfg.durationMs, completedAt: nowIso },
            endedAt: nowIso,
            completionSeq: nextSeq(),
          },
          eventMessage: `Delay "${step.label}" elapsed (${cfg.durationMs}ms)`,
        });
        this.emit(tenant.id, run.id, done.event);
        return { status: "done", updatedStep: done.step };
      }
      if (step.status === "PENDING") {
        // Persist nextAttemptAt (NO in-memory setTimeout!)
        const wakeAt = new Date(Date.now() + Math.min(cfg.durationMs, 10_000)).toISOString();
        const sched = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "PENDING",
          to: "SCHEDULED",
          set: {
            startedAt: nowIso,
            nextAttemptAt: wakeAt,
            input: { durationMs: cfg.durationMs },
          },
          eventMessage: `Scheduled durable delay until ${wakeAt}`,
        });
        this.emit(tenant.id, run.id, sched.event);
        return { status: "waiting", updatedStep: sched.step };
      }
    }

    // If step is already RUNNING awaiting an async callback
    if (step.status === "RUNNING" && step.callbackTokenHash) {
      return { status: "waiting", updatedStep: step };
    }

    // Check if RETRYING timer is not yet due
    if (step.status === "RETRYING" && step.nextAttemptAt && step.nextAttemptAt > nowIso) {
      return { status: "waiting", updatedStep: step };
    }

    const attempt = step.attempt + 1;
    const fromStatus = step.status;
    const started = await this.stateMachine.transitionStep({
      tenant,
      runId: run.id,
      nodeId: node.id,
      from: fromStatus,
      to: "RUNNING",
      set: {
        attempt,
        startedAt: step.startedAt ?? nowIso,
        nextAttemptAt: null,
        input: ctx.input as Record<string, unknown>,
      },
      eventMessage: `Executing "${step.label}" (attempt ${attempt}/${step.maxAttempts})`,
    });
    this.emit(tenant.id, run.id, started.event);

    try {
      if (node.type === "start") {
        const done = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "RUNNING",
          to: "SUCCEEDED",
          set: {
            output: run.input,
            endedAt: new Date().toISOString(),
            completionSeq: nextSeq(),
          },
          eventMessage: `Triggered at "${step.label}"`,
        });
        this.emit(tenant.id, run.id, done.event);
        return { status: "done", updatedStep: done.step };
      }

      if (node.type === "end") {
        const done = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "RUNNING",
          to: "SUCCEEDED",
          set: {
            output: {
              outcome: (node.data as { outcome?: string }).outcome ?? "success",
              completedAt: new Date().toISOString(),
              orderId: (run.input as { orderId?: string }).orderId,
            },
            endedAt: new Date().toISOString(),
            completionSeq: nextSeq(),
          },
          eventMessage: `Reached End node "${step.label}"`,
        });
        this.emit(tenant.id, run.id, done.event);
        return { status: "done", updatedStep: done.step };
      }

      if (node.type === "condition") {
        const condData = node.data as ConditionNodeData;
        const result = evaluateConditionSafe(condData.expression, ctx);
        const branch: "true" | "false" = result ? "true" : "false";
        const done = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "RUNNING",
          to: "SUCCEEDED",
          set: {
            output: { expression: condData.expression, result, branch },
            endedAt: new Date().toISOString(),
            completionSeq: nextSeq(),
          },
          eventMessage: `Condition "${step.label}" evaluated to ${branch}`,
        });
        this.emit(tenant.id, run.id, done.event);
        return { status: "done", updatedStep: done.step, branch };
      }

      // Task node execution by strategy kind
      const taskData = node.data as TaskNodeData;
      if (taskData.taskKind === "transform") {
        const cfg = taskData.config as TransformTaskConfig;
        const out = await this.scriptRunner.run(cfg.language, cfg.expression, ctx);
        const done = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "RUNNING",
          to: "SUCCEEDED",
          set: {
            output: out,
            endedAt: new Date().toISOString(),
            completionSeq: nextSeq(),
          },
          eventMessage: `Transform "${step.label}" completed (${this.scriptRunner.engine})`,
        });
        this.emit(tenant.id, run.id, done.event);
        return { status: "done", updatedStep: done.step };
      }

      if (taskData.taskKind === "notify") {
        const cfg = taskData.config as NotifyTaskConfig;
        const message = resolveTemplateString(cfg.template, ctx);
        const out = {
          delivered: true,
          channel: cfg.channel,
          recipient: resolveTemplateString(cfg.recipient, ctx),
          message,
          sentAt: new Date().toISOString(),
        };
        const done = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "RUNNING",
          to: "SUCCEEDED",
          set: {
            output: out,
            endedAt: new Date().toISOString(),
            completionSeq: nextSeq(),
          },
          eventMessage: `Notification sent via ${cfg.channel}`,
        });
        this.emit(tenant.id, run.id, done.event);
        return { status: "done", updatedStep: done.step };
      }

      // HTTP / Webhook Task
      const cfg = taskData.config as HttpTaskConfig;
      const targetUrl = resolveTemplateString(cfg.url, ctx);
      const renderedBody = cfg.bodyTemplate
        ? resolveTemplateString(cfg.bodyTemplate, ctx)
        : JSON.stringify({
            tenantId: tenant.id,
            runId: run.id,
            nodeId: node.id,
            input: run.input,
          });

      // Async "wait-for-callback" mode: sign token, fire outbound request, wait!
      if (cfg.mode === "async") {
        const callbackToken = crypto.randomBytes(24).toString("hex");
        const tokenHash = crypto
          .createHmac("sha256", this.config.OUTBOUND_HMAC_SECRET)
          .update(callbackToken)
          .digest("hex");
        const deadline = new Date(
          Date.now() + (cfg.callbackTimeoutMs ?? taskData.timeoutMs ?? 30_000)
        ).toISOString();

        await executeSignedHttpRequest({
          method: cfg.method,
          url: targetUrl,
          headers: {
            ...cfg.headers,
            "X-Tenant-Id": tenant.id,
            "X-Flowcraft-Callback-Url": `/api/v1/runs/${run.id}/steps/${node.id}/callback`,
            "X-Flowcraft-Callback-Token": callbackToken,
          },
          body: renderedBody,
          timeoutMs: taskData.timeoutMs ?? 8000,
          idempotencyKey: step.idempotencyKey,
          hmacSecret: this.config.OUTBOUND_HMAC_SECRET,
          allowPrivate: this.config.ALLOW_PRIVATE_HTTP_TARGETS,
        });

        const updated = await this.runRepo.updateStepFields(tenant, run.id, node.id, {
          callbackTokenHash: tokenHash,
          callbackDeadlineAt: deadline,
        });
        await this.stateMachine.appendSystemEvent(tenant, run.id, {
          type: "step.awaiting_callback",
          nodeId: node.id,
          message: `Waiting for async callback on "${step.label}" (deadline ${deadline})`,
          payload: { deadline },
        });
        return { status: "waiting", updatedStep: updated ?? started.step };
      }

      const httpRes = await executeSignedHttpRequest({
        method: cfg.method,
        url: targetUrl,
        headers: {
          ...cfg.headers,
          "X-Tenant-Id": tenant.id,
        },
        body: renderedBody,
        timeoutMs: taskData.timeoutMs ?? 8000,
        idempotencyKey: step.idempotencyKey,
        hmacSecret: this.config.OUTBOUND_HMAC_SECRET,
        allowPrivate: this.config.ALLOW_PRIVATE_HTTP_TARGETS,
      });

      const done = await this.stateMachine.transitionStep({
        tenant,
        runId: run.id,
        nodeId: node.id,
        from: "RUNNING",
        to: "SUCCEEDED",
        set: {
          output: httpRes.data,
          redactedHeaders: httpRes.redactedRequestHeaders,
          error: null,
          endedAt: new Date().toISOString(),
          completionSeq: nextSeq(),
        },
        eventMessage: `HTTP ${httpRes.statusCode} from "${step.label}" (${httpRes.durationMs}ms)`,
        eventPayload: { statusCode: httpRes.statusCode, durationMs: httpRes.durationMs },
      });
      this.emit(tenant.id, run.id, done.event);
      return { status: "done", updatedStep: done.step };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = err instanceof StepHttpError ? err.retryable : false;
      const retryAfterMs = err instanceof StepHttpError ? err.retryAfterMs : null;
      const policy = this.retryPolicyFor(node);

      if (retryable && attempt < policy.maxAttempts) {
        const delayMs =
          retryAfterMs ?? computeBackoffDelayMs(attempt, policy);
        const nextAttemptAt = new Date(Date.now() + delayMs).toISOString();
        const rt = await this.stateMachine.transitionStep({
          tenant,
          runId: run.id,
          nodeId: node.id,
          from: "RUNNING",
          to: "RETRYING",
          set: {
            error: msg,
            nextAttemptAt,
          },
          eventMessage: `Step "${step.label}" failed (${msg}). Retrying in ${delayMs}ms (attempt ${attempt + 1}/${policy.maxAttempts})`,
          eventPayload: { delayMs, nextAttemptAt, retryable: true },
        });
        this.emit(tenant.id, run.id, rt.event);
        return { status: "waiting", updatedStep: rt.step };
      }

      const ft = await this.stateMachine.transitionStep({
        tenant,
        runId: run.id,
        nodeId: node.id,
        from: "RUNNING",
        to: "FAILED",
        set: {
          error: msg,
          endedAt: new Date().toISOString(),
          nextAttemptAt: null,
        },
        eventMessage: `Step "${step.label}" failed permanently: ${msg}`,
        eventPayload: { retryable, attempt, maxAttempts: policy.maxAttempts },
      });
      this.emit(tenant.id, run.id, ft.event);
      return { status: "failed", updatedStep: ft.step, error: msg };
    }
  }

  private async failRunAndMaybeCompensate(
    tenant: TenantDTO,
    run: WorkflowRunDTO,
    graph: ExecutionGraph | null,
    reason: string
  ): Promise<void> {
    const failed = await this.stateMachine.transitionRun({
      tenant,
      runId: run.id,
      from: run.status,
      to: "FAILED",
      set: {
        error: reason,
        endedAt:
          run.compensationPolicy === SagaCompensationPolicy.BACKWARD_RECOVERY && graph
            ? null
            : new Date().toISOString(),
        lease:
          run.compensationPolicy === SagaCompensationPolicy.BACKWARD_RECOVERY && graph
            ? run.lease
            : null,
      },
      eventMessage: `Run failed: ${reason}`,
    });
    this.emit(tenant.id, run.id, failed.event);
    this.metrics.totalRunsFailed++;

    if (
      graph &&
      run.compensationPolicy === SagaCompensationPolicy.BACKWARD_RECOVERY
    ) {
      await this.runCompensation(tenant, failed.run, graph);
    }
  }

  private async handleCancellation(
    tenant: TenantDTO,
    run: WorkflowRunDTO,
    graph: ExecutionGraph
  ): Promise<void> {
    const cancelled = await this.stateMachine.transitionRun({
      tenant,
      runId: run.id,
      from: run.status,
      to: "CANCELLED",
      set: { endedAt: new Date().toISOString(), lease: null },
      eventMessage: "Run cancelled cooperatively by user request",
    });
    this.emit(tenant.id, run.id, cancelled.event);
    void graph;
  }

  /**
   * Executes Saga compensations in REVERSE completion order
   * (with reverse topological order as deterministic tie-breaker for parallel branches).
   */
  async runCompensation(
    tenant: TenantDTO,
    run: WorkflowRunDTO,
    graph: ExecutionGraph
  ): Promise<void> {
    let currRun = run;
    if (currRun.status === "FAILED") {
      const compStart = await this.stateMachine.transitionRun({
        tenant,
        runId: currRun.id,
        from: "FAILED",
        to: "COMPENSATING",
        eventMessage: "Initiating Saga backward-recovery compensation",
      });
      currRun = compStart.run;
      this.emit(tenant.id, currRun.id, compStart.event);
    }

    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const topoIndex = new Map(graph.topologicalOrder.map((id, i) => [id, i]));
    const steps = await this.runRepo.getSteps(tenant, currRun.id);
    const stepsMap = new Map(steps.map((s) => [s.nodeId, s]));

    // Only SUCCEEDED tasks with a compensation HTTP action need rollback
    const toCompensate = steps
      .filter((s) => {
        if (s.status !== "SUCCEEDED" && s.status !== "COMPENSATING") return false;
        const n = nodeMap.get(s.nodeId);
        if (!n || n.type !== "task") return false;
        const td = n.data as TaskNodeData;
        return Boolean(td.compensation);
      })
      .sort((a, b) => {
        const seqDiff = (b.completionSeq ?? -1) - (a.completionSeq ?? -1);
        if (seqDiff !== 0) return seqDiff;
        return (topoIndex.get(b.nodeId) ?? 0) - (topoIndex.get(a.nodeId) ?? 0);
      });

    let anyCompensationFailed = false;
    let failureDetail = "";

    for (const step of toCompensate) {
      const node = nodeMap.get(step.nodeId)!;
      const td = node.data as TaskNodeData;
      const comp = td.compensation!;
      const policy: RetryPolicy = comp.retryPolicy ?? {
        ...DEFAULT_RETRY_POLICY,
        maxAttempts: 3,
        baseDelayMs: 120,
      };

      if (step.status === "SUCCEEDED") {
        const st = await this.stateMachine.transitionStep({
          tenant,
          runId: currRun.id,
          nodeId: step.nodeId,
          from: "SUCCEEDED",
          to: "COMPENSATING",
          set: {
            "compensation.status": "COMPENSATING",
            "compensation.startedAt": new Date().toISOString(),
          },
          eventMessage: `Compensating "${step.label}" (reverse Saga order)`,
        });
        this.emit(tenant.id, currRun.id, st.event);
      }

      const ctx = this.buildTemplateContext(currRun, stepsMap);
      const url = resolveTemplateString(comp.url, ctx);
      const body = comp.bodyTemplate
        ? resolveTemplateString(comp.bodyTemplate, ctx)
        : JSON.stringify({
            tenantId: tenant.id,
            runId: currRun.id,
            nodeId: step.nodeId,
            stepOutput: step.output,
          });

      let compensated = false;
      let lastErr = "";
      let attempts = step.compensation.attempts;

      while (attempts < policy.maxAttempts && !compensated) {
        attempts++;
        try {
          const res = await executeSignedHttpRequest({
            method: comp.method ?? "POST",
            url,
            headers: {
              ...(comp.headers ?? {}),
              "X-Tenant-Id": tenant.id,
            },
            body,
            timeoutMs: comp.timeoutMs ?? 8000,
            idempotencyKey: `${step.idempotencyKey}:compensate`,
            hmacSecret: this.config.OUTBOUND_HMAC_SECRET,
            allowPrivate: this.config.ALLOW_PRIVATE_HTTP_TARGETS,
          });
          const done = await this.stateMachine.transitionStep({
            tenant,
            runId: currRun.id,
            nodeId: step.nodeId,
            from: "COMPENSATING",
            to: "COMPENSATED",
            set: {
              "compensation.status": "COMPENSATED",
              "compensation.attempts": attempts,
              "compensation.output": res.data,
              "compensation.error": null,
              "compensation.endedAt": new Date().toISOString(),
            },
            eventMessage: `Compensated "${step.label}" (attempt ${attempts})`,
          });
          stepsMap.set(step.nodeId, done.step);
          this.emit(tenant.id, currRun.id, done.event);
          compensated = true;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
          const retryable = err instanceof StepHttpError ? err.retryable : false;
          if (!retryable || attempts >= policy.maxAttempts) break;
          const delayMs = computeBackoffDelayMs(attempts, policy);
          await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, 500)));
        }
      }

      if (!compensated) {
        anyCompensationFailed = true;
        failureDetail = `Compensation failed for "${step.label}": ${lastErr}`;
        const cf = await this.stateMachine.transitionStep({
          tenant,
          runId: currRun.id,
          nodeId: step.nodeId,
          from: "COMPENSATING",
          to: "COMPENSATION_FAILED",
          set: {
            "compensation.status": "COMPENSATION_FAILED",
            "compensation.attempts": attempts,
            "compensation.error": lastErr,
            "compensation.endedAt": new Date().toISOString(),
          },
          eventMessage: failureDetail,
        });
        stepsMap.set(step.nodeId, cf.step);
        this.emit(tenant.id, currRun.id, cf.event);
        await this.runRepo.recordDeadLetter(tenant, {
          runId: currRun.id,
          nodeId: step.nodeId,
          reason: lastErr,
          payload: { stepOutput: step.output, url },
        });
      }
    }

    const endedAt = new Date().toISOString();
    if (anyCompensationFailed) {
      const cfRun = await this.stateMachine.transitionRun({
        tenant,
        runId: currRun.id,
        from: "COMPENSATING",
        to: "COMPENSATION_FAILED",
        set: {
          requiresManualIntervention: true,
          error: failureDetail,
          endedAt,
          lease: null,
        },
        eventMessage:
          "Saga compensation failed — manual intervention required (queued for Week 3 DLQ)",
      });
      this.emit(tenant.id, currRun.id, cfRun.event);
      await this.auditRepo.record(tenant, {
        actor: "saga-coordinator",
        actorType: "system",
        action: "run.compensation_failed",
        resourceType: "workflow_run",
        resourceId: currRun.id,
        metadata: { error: failureDetail, requiresManualIntervention: true },
        requestId: null,
      });
    } else {
      const compRun = await this.stateMachine.transitionRun({
        tenant,
        runId: currRun.id,
        from: "COMPENSATING",
        to: "COMPENSATED",
        set: { endedAt, lease: null },
        eventMessage: `Saga compensated all ${toCompensate.length} step(s) in reverse order`,
      });
      this.emit(tenant.id, currRun.id, compRun.event);
      this.metrics.totalRunsCompensated++;
    }

    if (currRun.startedAt) {
      this.metrics.totalRunDuration.push(
        new Date(endedAt).getTime() - new Date(currRun.startedAt).getTime()
      );
    }
  }
}
