import { AsyncLocalStorage } from "node:async_hooks";
import type { ApiKeyDTO, TenantDTO } from "@flowcraft/shared";
import type { Db } from "mongodb";
import { TenantIsolationError } from "../errors.js";

export interface TenantExecutionContext {
  tenant: TenantDTO;
  tenantDb: Db;
  apiKey: ApiKeyDTO | null;
  actor: string;
  actorType: "api_key" | "dashboard" | "system";
  requestId: string;
}

const storage = new AsyncLocalStorage<TenantExecutionContext>();

export function runWithTenantContext<T>(
  ctx: TenantExecutionContext,
  fn: () => T
): T {
  return storage.run(ctx, fn);
}

export function getTenantContext(): TenantExecutionContext | undefined {
  return storage.getStore();
}

export function requireTenantContext(): TenantExecutionContext {
  const ctx = storage.getStore();
  if (!ctx) {
    throw new TenantIsolationError(
      "Missing tenant context in AsyncLocalStorage — refusing to run tenant-scoped query."
    );
  }
  return ctx;
}
