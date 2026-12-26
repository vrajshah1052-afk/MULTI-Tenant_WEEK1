import crypto from "node:crypto";
import type { AuditLogDTO, TenantDTO } from "@flowcraft/shared";
import type { TenantScopedDoc } from "../db/guardedCollection.js";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";

interface AuditLogDoc extends TenantScopedDoc {
  id: string;
  tenantId: string;
  actor: string;
  actorType: "api_key" | "dashboard" | "system";
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  requestId: string | null;
  timestamp: string;
}

export class AuditRepository {
  private readonly strategies: TenantStrategyRegistry;

  constructor(strategies: TenantStrategyRegistry) {
    this.strategies = strategies;
  }

  private async col(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<AuditLogDoc>(tenant, "audit_logs");
  }

  async record(
    tenant: TenantDTO,
    entry: Omit<AuditLogDTO, "id" | "tenantId" | "timestamp">
  ): Promise<AuditLogDTO> {
    const col = await this.col(tenant);
    const doc: AuditLogDoc = {
      id: `aud_${crypto.randomBytes(6).toString("hex")}`,
      tenantId: tenant.id,
      ...entry,
      timestamp: new Date().toISOString(),
    };
    await col.insertOne(doc);
    return doc;
  }

  async list(tenant: TenantDTO, limit = 50): Promise<AuditLogDTO[]> {
    const col = await this.col(tenant);
    const docs = await col.find({}, { sort: { timestamp: -1 }, limit });
    return docs.map(({ _id: _, ...rest }) => rest);
  }

  async count(tenant: TenantDTO): Promise<number> {
    const col = await this.col(tenant);
    return col.countDocuments({});
  }
}
