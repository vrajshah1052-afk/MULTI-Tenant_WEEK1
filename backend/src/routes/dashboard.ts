import { Router } from "express";
import type { WorkflowRepository } from "../repositories/workflowRepo.js";
import type { ApiKeyRepository } from "../repositories/apiKeyRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";

export function createDashboardRouter(deps: {
  workflowRepo: WorkflowRepository;
  apiKeyRepo: ApiKeyRepository;
  auditRepo: AuditRepository;
}) {
  const router = Router();

  router.get("/", async (req, res, next) => {
    try {
      const [wfStats, activeApiKeys, recentAuditCount] = await Promise.all([
        deps.workflowRepo.countStats(req.tenant!),
        deps.apiKeyRepo.countActiveForTenant(req.tenant!.id),
        deps.auditRepo.count(req.tenant!),
      ]);
      res.json({
        stats: {
          ...wfStats,
          activeApiKeys,
          recentAuditCount,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
