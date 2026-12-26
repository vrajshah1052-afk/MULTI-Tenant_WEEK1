import type { NextFunction, Request, Response } from "express";
import type { ApiKeyDTO } from "@flowcraft/shared";
import type { AppConfig } from "../config.js";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";
import { runWithTenantContext } from "../db/context.js";
import { AppError } from "../errors.js";
import type { TenantRepository } from "../repositories/tenantRepo.js";
import type { ApiKeyRepository } from "../repositories/apiKeyRepo.js";
import {
  isApiKeyActive,
  parseApiKey,
  verifyApiKeyHash,
} from "../security/apiKey.js";

function extractSubdomainSlug(hostHeader: string | undefined, baseDomain: string): string | null {
  if (!hostHeader) return null;
  const host = hostHeader.split(":")[0].toLowerCase();
  const base = baseDomain.toLowerCase();

  if (host.endsWith(`.${base}`)) {
    const sub = host.slice(0, -(base.length + 1));
    if (sub && !sub.includes(".") && sub !== "www" && sub !== "api") {
      return sub;
    }
  }
  if (host.endsWith(".localhost")) {
    const sub = host.slice(0, -".localhost".length);
    if (sub && !sub.includes(".") && sub !== "www" && sub !== "api") {
      return sub;
    }
  }
  return null;
}

function extractRawApiKey(req: Request): string | null {
  const xApiKey = req.header("x-api-key");
  if (xApiKey && xApiKey.trim().length > 0) return xApiKey.trim();

  const auth = req.header("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token.startsWith("wf_live_")) return token;
  }
  return null;
}

export function createTenantContextMiddleware(deps: {
  config: AppConfig;
  tenantRepo: TenantRepository;
  apiKeyRepo: ApiKeyRepository;
  strategies: TenantStrategyRegistry;
}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      let tenant = null;
      let authenticatedKey: ApiKeyDTO | null = null;
      let actor = "dashboard-user";
      let actorType: "api_key" | "dashboard" | "system" = "dashboard";
      let resolvedVia: "api_key" | "header" | "subdomain" | null = null;

      // 1. Priority 1: API Key
      const rawKey = extractRawApiKey(req);
      if (rawKey) {
        const parsed = parseApiKey(rawKey);
        if (!parsed) {
          throw new AppError(401, "INVALID_API_KEY", "Malformed API key format.");
        }
        const candidates = await deps.apiKeyRepo.findRecordsByPrefix(parsed.prefix);
        const match = candidates.find((rec) =>
          verifyApiKeyHash(parsed.fullKey, rec.keyHash, deps.config.API_KEY_HMAC_SECRET)
        );
        if (!match) {
          throw new AppError(401, "INVALID_API_KEY", "API key is invalid.");
        }
        const statusCheck = isApiKeyActive(match);
        if (!statusCheck.valid) {
          throw new AppError(
            401,
            "API_KEY_INACTIVE",
            statusCheck.reason ?? "API key is no longer active."
          );
        }
        tenant = await deps.tenantRepo.findByIdOrSlug(match.tenantId);
        if (!tenant) {
          throw new AppError(401, "TENANT_NOT_FOUND", "API key references an unknown tenant.");
        }
        authenticatedKey = deps.apiKeyRepo.toDTO(match);
        actor = `key:${match.prefix}…${match.last4}`;
        actorType = "api_key";
        resolvedVia = "api_key";
        void deps.apiKeyRepo.touchLastUsed(match.id);
      }

      // 2. Priority 2: X-Tenant-Id header
      if (!tenant && deps.config.ALLOW_HEADER_TENANT_FALLBACK) {
        const headerTenant = req.header("x-tenant-id")?.trim();
        if (headerTenant) {
          tenant = await deps.tenantRepo.findByIdOrSlug(headerTenant);
          if (!tenant) {
            throw new AppError(
              404,
              "TENANT_NOT_FOUND",
              `Tenant "${headerTenant}" does not exist.`
            );
          }
          resolvedVia = "header";
        }
      }

      // 3. Priority 3: Subdomain
      if (!tenant) {
        const subSlug = extractSubdomainSlug(req.header("host"), deps.config.BASE_DOMAIN);
        if (subSlug) {
          tenant = await deps.tenantRepo.findByIdOrSlug(subSlug);
          if (!tenant) {
            throw new AppError(
              404,
              "TENANT_NOT_FOUND",
              `Tenant subdomain "${subSlug}" does not exist.`
            );
          }
          resolvedVia = "subdomain";
        }
      }

      if (!tenant) {
        throw new AppError(
          400,
          "TENANT_REQUIRED",
          "Could not resolve tenant. Supply an API key, X-Tenant-Id header, or tenant subdomain."
        );
      }

      if (tenant.status === "suspended") {
        throw new AppError(
          403,
          "TENANT_SUSPENDED",
          `Tenant "${tenant.slug}" is currently suspended.`
        );
      }

      const strategy = deps.strategies.forTenant(tenant);
      await strategy.ensureIndexes(tenant);
      const tenantDb = await strategy.getDb(tenant);

      req.tenant = tenant;
      req.tenantDb = tenantDb;
      req.apiKey = authenticatedKey;
      req.tenantResolvedVia = resolvedVia ?? undefined;
      res.setHeader("X-Tenant-Id", tenant.id);
      res.setHeader("X-Tenant-Isolation", tenant.isolationMode);

      runWithTenantContext(
        {
          tenant,
          tenantDb,
          apiKey: authenticatedKey,
          actor,
          actorType,
          requestId: req.requestId,
        },
        () => next()
      );
    } catch (err) {
      next(err);
    }
  };
}
