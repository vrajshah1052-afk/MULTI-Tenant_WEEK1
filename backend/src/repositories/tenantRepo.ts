import crypto from "node:crypto";
import type { Collection, Db } from "mongodb";
import type {
  IsolationMode,
  PlanTier,
  TenantDTO,
  TenantStatus,
} from "@flowcraft/shared";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";
import { AppError } from "../errors.js";

interface TenantRecord {
  id: string;
  slug: string;
  name: string;
  isolationMode: IsolationMode;
  planTier: PlanTier;
  status: TenantStatus;
  createdAt: string;
  updatedAt: string;
}

export class TenantRepository {
  private readonly col: Collection<TenantRecord>;
  private readonly strategies: TenantStrategyRegistry;

  constructor(controlDb: Db, strategies: TenantStrategyRegistry) {
    this.col = controlDb.collection<TenantRecord>("tenants");
    this.strategies = strategies;
  }

  public toDTO(rec: TenantRecord): TenantDTO {
    return {
      id: rec.id,
      slug: rec.slug,
      name: rec.name,
      isolationMode: rec.isolationMode,
      planTier: rec.planTier,
      status: rec.status,
      databaseName: this.strategies.forMode(rec.isolationMode).databaseNameFor(rec.id),
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  async list(): Promise<TenantDTO[]> {
    const recs = await this.col.find({}).sort({ createdAt: 1 }).toArray();
    return recs.map((r) => this.toDTO(r));
  }

  async findByIdOrSlug(idOrSlug: string): Promise<TenantDTO | null> {
    const rec = await this.col.findOne({
      $or: [{ id: idOrSlug }, { slug: idOrSlug.toLowerCase() }],
    });
    return rec ? this.toDTO(rec) : null;
  }

  async create(input: {
    id?: string;
    slug: string;
    name: string;
    isolationMode: IsolationMode;
    planTier: PlanTier;
    status?: TenantStatus;
  }): Promise<TenantDTO> {
    const slug = input.slug.toLowerCase();
    const existing = await this.col.findOne({ slug });
    if (existing) {
      throw new AppError(409, "TENANT_EXISTS", `Tenant slug "${slug}" already exists.`);
    }
    const now = new Date().toISOString();
    const rec: TenantRecord = {
      id: input.id ?? `tnt_${crypto.randomBytes(6).toString("hex")}`,
      slug,
      name: input.name,
      isolationMode: input.isolationMode,
      planTier: input.planTier,
      status: input.status ?? "active",
      createdAt: now,
      updatedAt: now,
    };
    await this.col.insertOne(rec);
    const dto = this.toDTO(rec);
    await this.strategies.forTenant(dto).ensureIndexes(dto);
    return dto;
  }

  async update(
    idOrSlug: string,
    patch: Partial<Pick<TenantRecord, "name" | "isolationMode" | "planTier" | "status">>
  ): Promise<TenantDTO> {
    const existing = await this.findByIdOrSlug(idOrSlug);
    if (!existing) {
      throw new AppError(404, "TENANT_NOT_FOUND", `Tenant "${idOrSlug}" not found.`);
    }
    const now = new Date().toISOString();
    const updated = await this.col.findOneAndUpdate(
      { id: existing.id },
      { $set: { ...patch, updatedAt: now } },
      { returnDocument: "after" }
    );
    if (!updated) {
      throw new AppError(404, "TENANT_NOT_FOUND", `Tenant "${idOrSlug}" not found.`);
    }
    const dto = this.toDTO(updated);
    if (patch.isolationMode) {
      await this.strategies.forTenant(dto).ensureIndexes(dto);
    }
    return dto;
  }

  async delete(idOrSlug: string): Promise<boolean> {
    const existing = await this.findByIdOrSlug(idOrSlug);
    if (!existing) return false;
    const res = await this.col.deleteOne({ id: existing.id });
    return res.deletedCount > 0;
  }
}
