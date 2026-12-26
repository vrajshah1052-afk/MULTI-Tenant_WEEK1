import type { NextFunction, Request, Response } from "express";
import type { ApiKeyScope } from "@flowcraft/shared";
import { AppError } from "../errors.js";

/**
 * Enforces API key scope when the caller authenticated via an API key.
 * Dashboard/header-authenticated requests (no API key) are treated as interactive session requests.
 */
export function requireScope(scope: ApiKeyScope) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.apiKey) {
      next();
      return;
    }
    if (!req.apiKey.scopes.includes(scope) && !req.apiKey.scopes.includes("tenant:admin")) {
      next(
        new AppError(
          403,
          "INSUFFICIENT_SCOPE",
          `API key is missing required scope "${scope}".`,
          { required: scope, granted: req.apiKey.scopes }
        )
      );
      return;
    }
    next();
  };
}
