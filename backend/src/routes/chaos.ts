import { Router } from "express";
import { chaosUpdateSchema } from "@flowcraft/shared";
import { request as undiciRequest } from "undici";
import type { AppConfig } from "../config.js";
import { validateBody } from "../middleware/validate.js";
import { AppError } from "../errors.js";

export function createChaosRouter(config: AppConfig) {
  const router = Router();
  const base = config.MOCK_PARTNERS_URL.replace(/\/$/, "");

  router.get("/chaos", async (req, res, next) => {
    try {
      const tenantId = req.tenant?.id ?? String(req.query.tenantId ?? "default");
      const resp = await undiciRequest(`${base}/chaos/${encodeURIComponent(tenantId)}`);
      const body = await resp.body.json();
      res.status(resp.statusCode).json(body);
    } catch (err) {
      next(
        new AppError(
          503,
          "MOCK_PARTNERS_UNAVAILABLE",
          `mock-partners service unreachable at ${base}: ${err instanceof Error ? err.message : String(err)}`
        )
      );
    }
  });

  router.post("/chaos", validateBody(chaosUpdateSchema), async (req, res, next) => {
    try {
      const tenantId = req.body.tenantId ?? req.tenant?.id ?? "default";
      const resp = await undiciRequest(`${base}/chaos/${encodeURIComponent(tenantId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req.body),
      });
      const body = await resp.body.json();
      res.status(resp.statusCode).json(body);
    } catch (err) {
      next(
        new AppError(
          503,
          "MOCK_PARTNERS_UNAVAILABLE",
          `mock-partners service unreachable at ${base}: ${err instanceof Error ? err.message : String(err)}`
        )
      );
    }
  });

  router.post("/chaos/reset", async (req, res, next) => {
    try {
      const tenantId = req.body?.tenantId ?? req.tenant?.id ?? "default";
      const resp = await undiciRequest(`${base}/chaos/${encodeURIComponent(tenantId)}/reset`, {
        method: "POST",
      });
      const body = await resp.body.json();
      res.status(resp.statusCode).json(body);
    } catch (err) {
      next(
        new AppError(
          503,
          "MOCK_PARTNERS_UNAVAILABLE",
          `mock-partners service unreachable at ${base}: ${err instanceof Error ? err.message : String(err)}`
        )
      );
    }
  });

  return router;
}
