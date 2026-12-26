import { Router } from "express";
import type { AuditRepository } from "../repositories/auditRepo.js";
import { requireScope } from "../middleware/requireScope.js";

export function createAuditRouter(auditRepo: AuditRepository) {
  const router = Router();

  router.get("/", requireScope("audit:read"), async (req, res, next) => {
    try {
      const limitParam = Number.parseInt(String(req.query.limit ?? "50"), 10);
      const limit = Number.isFinite(limitParam)
        ? Math.min(Math.max(limitParam, 1), 200)
        : 50;
      const logs = await auditRepo.list(req.tenant!, limit);
      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
