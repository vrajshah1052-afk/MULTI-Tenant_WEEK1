import { Router } from "express";
import { ingestEventSchema } from "@flowcraft/shared";
import type { RunRepository } from "../repositories/runRepo.js";
import type { AuditRepository } from "../repositories/auditRepo.js";
import type { ChangeStreamManager } from "../engine/changeStreamManager.js";
import { validateBody } from "../middleware/validate.js";
import { requireScope } from "../middleware/requireScope.js";

export function createEventsRouter(deps: {
  runRepo: RunRepository;
  auditRepo: AuditRepository;
  changeStreamManager: ChangeStreamManager | null;
  changeStreamsActive: () => boolean;
}) {
  const router = Router();

  router.get("/", requireScope("runs:read"), async (req, res, next) => {
    try {
      const limit = Number(req.query.limit ?? 30) || 30;
      const events = await deps.runRepo.listTriggerEvents(req.tenant!, limit);
      res.json({ events });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/",
    requireScope("events:write"),
    validateBody(ingestEventSchema),
    async (req, res, next) => {
      try {
        const { event, deduplicated } = await deps.runRepo.recordTriggerEvent(
          req.tenant!,
          req.body
        );

        let dispatchedRunIds: string[] = [];
        // When Change Streams are active (replica set), the stream automatically dispatches.
        // On standalone MongoDB fallback, dispatch synchronously so events still trigger runs!
        if (!deduplicated && !deps.changeStreamsActive() && deps.changeStreamManager) {
          dispatchedRunIds = await deps.changeStreamManager.dispatchTriggerEvent(event);
        }

        await deps.auditRepo.record(req.tenant!, {
          actor: req.apiKey ? `key:${req.apiKey.prefix}…` : "dashboard-user",
          actorType: req.apiKey ? "api_key" : "dashboard",
          action: deduplicated ? "event.deduplicated" : "event.ingested",
          resourceType: "trigger_event",
          resourceId: event.id,
          metadata: { type: event.type, dedupeKey: event.dedupeKey },
          requestId: req.requestId,
        });

        res.status(deduplicated ? 200 : 202).json({
          event,
          deduplicated,
          changeStreamMode: deps.changeStreamsActive() ? "replica-set-stream" : "direct-dispatch-fallback",
          dispatchedRunIds,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
