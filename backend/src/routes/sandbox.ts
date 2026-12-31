import { Router } from "express";
import { z } from "zod";
import type { ScriptRunner } from "../engine/scriptRunner.js";
import { SandboxError } from "../engine/sandbox/workerSandbox.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import { validateBody } from "../middleware/validate.js";
import { requireScope } from "../middleware/requireScope.js";
import { AppError } from "../errors.js";

const executeSandboxSchema = z.object({
  language: z.enum(["javascript", "jsonata", "json-logic"]).default("javascript"),
  expression: z.string().trim().min(1, "Script expression is required").max(16_000),
  context: z
    .object({
      input: z.record(z.unknown()).default({}),
      steps: z.record(z.unknown()).default({}),
    })
    .default({ input: {}, steps: {} }),
});

function statusForSandboxError(err: SandboxError): number {
  switch (err.code) {
    case "SANDBOX_TIMEOUT":
      return 408;
    case "SANDBOX_MEMORY_LIMIT":
    case "SANDBOX_OUTPUT_TOO_LARGE":
      return 413;
    case "SANDBOX_INVALID_SCRIPT":
    case "SANDBOX_RUNTIME_ERROR":
    default:
      return 422;
  }
}

export function createSandboxRouter(deps: {
  scriptRunner: ScriptRunner;
  auditRepo: AuditRepository;
  limits: {
    timeoutMs: number;
    maxHeapMb: number;
    maxOutputBytes: number;
  };
}) {
  const router = Router();

  router.get("/info", requireScope("workflows:read"), (_req, res) => {
    res.json({
      engine: deps.scriptRunner.engine,
      limits: deps.limits,
      supportedLanguages: ["javascript", "jsonata", "json-logic"],
    });
  });

  router.post(
    "/execute",
    requireScope("workflows:write"),
    validateBody(executeSandboxSchema),
    async (req, res, next) => {
      const started = performance.now();
      try {
        const output = await deps.scriptRunner.run(
          req.body.language,
          req.body.expression,
          req.body.context
        );
        const durationMs = Math.round((performance.now() - started) * 100) / 100;

        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "sandbox.executed",
          resourceType: "sandbox",
          resourceId: null,
          metadata: {
            language: req.body.language,
            engine: deps.scriptRunner.engine,
            durationMs,
            ok: true,
          },
          requestId: req.requestId,
        });

        res.json({
          output,
          durationMs,
          engine: deps.scriptRunner.engine,
        });
      } catch (err) {
        if (err instanceof SandboxError) {
          await deps.auditRepo.record(req.tenant!, {
            actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
            actorType: req.apiKey ? "api_key" : "dashboard",
            action: "sandbox.blocked",
            resourceType: "sandbox",
            resourceId: null,
            metadata: {
              language: req.body.language,
              code: err.code,
              durationMs: err.durationMs,
            },
            requestId: req.requestId,
          });
          next(
            new AppError(statusForSandboxError(err), err.code, err.message, {
              durationMs: err.durationMs,
            })
          );
          return;
        }
        next(
          new AppError(
            422,
            "SANDBOX_EXECUTION_ERROR",
            err instanceof Error ? err.message : "Transform execution failed."
          )
        );
      }
    }
  );

  return router;
}
