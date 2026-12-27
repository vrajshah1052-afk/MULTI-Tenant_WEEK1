import { Router } from "express";
import {
  createWorkflowSchema,
  publishWorkflowSchema,
  updateWorkflowSchema,
  updateWorkflowTriggersSchema,
  validateWorkflowGraph,
  workflowGraphSchema,
} from "@flowcraft/shared";
import type { WorkflowRepository } from "../repositories/workflowRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import { validateBody } from "../middleware/validate.js";
import { requireScope } from "../middleware/requireScope.js";
import { AppError } from "../errors.js";

export function createWorkflowsRouter(deps: {
  workflowRepo: WorkflowRepository;
  auditRepo: AuditRepository;
}) {
  const router = Router();

  router.get("/", requireScope("workflows:read"), async (req, res, next) => {
    try {
      const workflows = await deps.workflowRepo.list(req.tenant!);
      res.json({ workflows });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/validate",
    requireScope("workflows:read"),
    validateBody(workflowGraphSchema),
    (req, res) => {
      const result = validateWorkflowGraph(req.body);
      res.status(result.valid ? 200 : 422).json(result);
    }
  );

  router.post(
    "/",
    requireScope("workflows:write"),
    validateBody(createWorkflowSchema),
    async (req, res, next) => {
      try {
        const workflow = await deps.workflowRepo.create(req.tenant!, req.body);
        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "workflow.created",
          resourceType: "workflow",
          resourceId: workflow.id,
          metadata: { name: workflow.name },
          requestId: req.requestId,
        });
        res.status(201).json({ workflow });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/:id", requireScope("workflows:read"), async (req, res, next) => {
    try {
      const workflow = await deps.workflowRepo.getById(req.tenant!, req.params.id);
      if (!workflow) {
        throw new AppError(404, "WORKFLOW_NOT_FOUND", "Workflow not found.");
      }
      res.json({ workflow });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/:id",
    requireScope("workflows:write"),
    validateBody(updateWorkflowSchema),
    async (req, res, next) => {
      try {
        const workflow = await deps.workflowRepo.update(
          req.tenant!,
          req.params.id,
          req.body
        );
        res.json({ workflow });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete("/:id", requireScope("workflows:write"), async (req, res, next) => {
    try {
      const deleted = await deps.workflowRepo.delete(req.tenant!, req.params.id);
      if (!deleted) {
        throw new AppError(404, "WORKFLOW_NOT_FOUND", "Workflow not found.");
      }
      await deps.auditRepo.record(req.tenant!, {
        actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
        actorType: req.apiKey ? "api_key" : "dashboard",
        action: "workflow.deleted",
        resourceType: "workflow",
        resourceId: req.params.id,
        metadata: {},
        requestId: req.requestId,
      });
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/:id/validate",
    requireScope("workflows:read"),
    async (req, res, next) => {
      try {
        const wf = await deps.workflowRepo.getById(req.tenant!, req.params.id);
        if (!wf) {
          throw new AppError(404, "WORKFLOW_NOT_FOUND", "Workflow not found.");
        }
        const graph = req.body?.nodes && req.body?.edges ? req.body : wf.draft;
        const result = validateWorkflowGraph(graph);
        res.status(result.valid ? 200 : 422).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/publish",
    requireScope("workflows:publish"),
    validateBody(publishWorkflowSchema),
    async (req, res, next) => {
      try {
        const actor = req.apiKey
          ? `key:${req.apiKey.prefix}…${req.apiKey.last4}`
          : "dashboard-user";
        const result = await deps.workflowRepo.publish(
          req.tenant!,
          req.params.id,
          actor,
          req.body.notes
        );
        await deps.auditRepo.record(req.tenant!, {
          actor,
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "workflow.published",
          resourceType: "workflow",
          resourceId: result.workflow.id,
          metadata: {
            versionNumber: result.version.versionNumber,
            hash: result.version.hash,
          },
          requestId: req.requestId,
        });
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/:id/versions",
    requireScope("workflows:read"),
    async (req, res, next) => {
      try {
        const versions = await deps.workflowRepo.listVersions(
          req.tenant!,
          req.params.id
        );
        res.json({ versions });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/versions/:version/restore",
    requireScope("workflows:write"),
    async (req, res, next) => {
      try {
        const versionNumber = Number.parseInt(req.params.version, 10);
        if (!Number.isFinite(versionNumber) || versionNumber < 1) {
          throw new AppError(400, "INVALID_VERSION", "Version must be a positive integer.");
        }
        const workflow = await deps.workflowRepo.restoreVersion(
          req.tenant!,
          req.params.id,
          versionNumber
        );
        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "workflow.version_restored",
          resourceType: "workflow",
          resourceId: workflow.id,
          metadata: { restoredVersion: versionNumber },
          requestId: req.requestId,
        });
        res.json({ workflow });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/:id/triggers",
    requireScope("workflows:read"),
    async (req, res, next) => {
      try {
        const wf = await deps.workflowRepo.getById(req.tenant!, req.params.id);
        if (!wf) {
          throw new AppError(404, "WORKFLOW_NOT_FOUND", "Workflow not found.");
        }
        res.json({ triggers: wf.triggers ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );

  router.put(
    "/:id/triggers",
    requireScope("workflows:write"),
    validateBody(updateWorkflowTriggersSchema),
    async (req, res, next) => {
      try {
        const workflow = await deps.workflowRepo.updateTriggers(
          req.tenant!,
          req.params.id,
          req.body.triggers
        );
        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "workflow.triggers_updated",
          resourceType: "workflow",
          resourceId: workflow.id,
          metadata: { count: req.body.triggers.length },
          requestId: req.requestId,
        });
        res.json({ workflow, triggers: workflow.triggers ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );

  // Execution runs for a workflow
  router.get(
    "/:id/runs",
    requireScope("runs:read"),
    async (req, res, next) => {
      try {
        const runs = await deps.workflowRepo.listRunsStub(
          req.tenant!,
          req.params.id
        );
        res.json({ runs });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
