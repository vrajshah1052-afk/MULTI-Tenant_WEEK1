import { Router } from "express";
import type { EngineMetrics } from "../engine/metrics.js";
import type { ChangeStreamManager } from "../engine/changeStreamManager.js";
import type { SseRunStreamHub } from "../engine/sseHub.js";

export function createMetricsRouter(deps: {
  metrics: EngineMetrics;
  changeStreamManager: ChangeStreamManager | null;
  sseHub: SseRunStreamHub;
  changeStreamsActive: () => boolean;
}) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({
      ...deps.metrics.snapshot(),
      changeStreams: {
        active: deps.changeStreamsActive(),
        watcherId: deps.changeStreamManager?.watcherId ?? null,
        recentEvents: deps.changeStreamManager?.recentEvents.slice(-20) ?? [],
      },
      sse: {
        activeSubscriptions: deps.sseHub.activeSubscriptionCount(),
      },
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
