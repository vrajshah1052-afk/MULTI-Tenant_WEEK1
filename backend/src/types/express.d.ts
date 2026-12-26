import type { ApiKeyDTO, TenantDTO } from "@flowcraft/shared";
import type { Db } from "mongodb";

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      tenant?: TenantDTO;
      tenantDb?: Db;
      apiKey?: ApiKeyDTO | null;
      tenantResolvedVia?: "api_key" | "header" | "subdomain";
    }
  }
}

export {};
