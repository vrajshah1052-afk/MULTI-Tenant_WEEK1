import { Router } from "express";
import type { WorkflowRepository } from "../repositories/workflowRepo.js";
import type { ApiKeyRepository } from "../repositories/apiKeyRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import type { RunRepository } from "../repositories/runRepo.js";

export function createDashboardRouter(deps: {
  workflowRepo: WorkflowRepository;
  apiKeyRepo: ApiKeyRepository;
  auditRepo: AuditRepository;
  runRepo: RunRepository;
}) {
  const router = Router();

  router.get("/", async (req, res, next) => {
    try {
      const [wfStats, activeApiKeys, recentAuditCount, runStats] = await Promise.all([
        deps.workflowRepo.countStats(req.tenant!),
        deps.apiKeyRepo.countActiveForTenant(req.tenant!.id),
        deps.auditRepo.count(req.tenant!),
        deps.runRepo.getRunDashboardStats(req.tenant!),
      ]);
      res.json({
        stats: {
          ...wfStats,
          activeApiKeys,
          recentAuditCount,
        },
        runStats,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
