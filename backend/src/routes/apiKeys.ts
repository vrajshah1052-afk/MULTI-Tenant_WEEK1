import { Router } from "express";
import { createApiKeySchema, rotateApiKeySchema } from "@flowcraft/shared";
import type { ApiKeyRepository } from "../repositories/apiKeyRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import { validateBody } from "../middleware/validate.js";
import { requireScope } from "../middleware/requireScope.js";

export function createApiKeysRouter(deps: {
  apiKeyRepo: ApiKeyRepository;
  auditRepo: AuditRepository;
}) {
  const router = Router();

  router.get("/", requireScope("keys:manage"), async (req, res, next) => {
    try {
      const keys = await deps.apiKeyRepo.listForTenant(req.tenant!.id);
      res.json({ keys });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/",
    requireScope("keys:manage"),
    validateBody(createApiKeySchema),
    async (req, res, next) => {
      try {
        const result = await deps.apiKeyRepo.create({
          tenantId: req.tenant!.id,
          name: req.body.name,
          scopes: req.body.scopes,
          expiresInDays: req.body.expiresInDays ?? null,
        });
        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "api_key.created",
          resourceType: "api_key",
          resourceId: result.key.id,
          metadata: {
            prefix: result.key.prefix,
            scopes: result.key.scopes,
            expiresAt: result.key.expiresAt,
          },
          requestId: req.requestId,
        });
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/rotate",
    requireScope("keys:manage"),
    validateBody(rotateApiKeySchema),
    async (req, res, next) => {
      try {
        const result = await deps.apiKeyRepo.rotate(
          req.tenant!.id,
          req.params.id,
          req.body.graceWindowSeconds
        );
        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: "api_key.rotated",
          resourceType: "api_key",
          resourceId: result.newKey.key.id,
          metadata: {
            rotatedFromId: result.oldKey.id,
            graceUntil: result.oldKey.graceUntil,
          },
          requestId: req.requestId,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post("/:id/revoke", requireScope("keys:manage"), async (req, res, next) => {
    try {
      const revoked = await deps.apiKeyRepo.revoke(req.tenant!.id, req.params.id);
      await deps.auditRepo.record(req.tenant!, {
        actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
        actorType: req.apiKey ? "api_key" : "dashboard",
        action: "api_key.revoked",
        resourceType: "api_key",
        resourceId: revoked.id,
        metadata: { prefix: revoked.prefix },
        requestId: req.requestId,
      });
      res.json({ key: revoked });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
