import type { NextFunction, Request, Response } from "express";
import type { Logger } from "../logger.js";

export function createLoggingMiddleware(logger: Logger) {
  return (req: Request, res: Response, next: NextFunction) => {
    const start = performance.now();
    res.on("finish", () => {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      logger.info(
        {
          requestId: req.requestId,
          method: req.method,
          path: req.originalUrl,
          statusCode: res.statusCode,
          durationMs,
          tenantId: req.tenant?.id,
          apiKeyPrefix: req.apiKey?.prefix,
        },
        "http_request"
      );
    });
    next();
  };
}
