import crypto from "node:crypto";
import type { Collection, Db } from "mongodb";
import type {
  ApiKeyCreateResponse,
  ApiKeyDTO,
  ApiKeyScope,
} from "@flowcraft/shared";
import { AppError } from "../errors.js";
import { generateApiKey } from "../security/apiKey.js";

export interface ApiKeyRecord {
  id: string;
  tenantId: string;
  name: string;
  prefix: string;
  last4: string;
  keyHash: string;
  scopes: ApiKeyScope[];
  status: "active" | "rotating" | "revoked" | "expired";
  expiresAt: string | null;
  graceUntil: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  rotatedFromId: string | null;
}

export class ApiKeyRepository {
  private readonly col: Collection<ApiKeyRecord>;
  private readonly hmacSecret: string;
  private readonly defaultGraceSeconds: number;

  constructor(controlDb: Db, hmacSecret: string, defaultGraceSeconds: number) {
    this.col = controlDb.collection<ApiKeyRecord>("api_keys");
    this.hmacSecret = hmacSecret;
    this.defaultGraceSeconds = defaultGraceSeconds;
  }

  public toDTO(rec: ApiKeyRecord): ApiKeyDTO {
    const now = Date.now();
    let effectiveStatus = rec.status;
    if (
      (effectiveStatus === "active" || effectiveStatus === "rotating") &&
      rec.expiresAt &&
      new Date(rec.expiresAt).getTime() <= now
    ) {
      effectiveStatus = "expired";
    }
    if (
      effectiveStatus === "rotating" &&
      rec.graceUntil &&
      new Date(rec.graceUntil).getTime() <= now
    ) {
      effectiveStatus = "expired";
    }
    return {
      id: rec.id,
      tenantId: rec.tenantId,
      name: rec.name,
      prefix: rec.prefix,
      last4: rec.last4,
      scopes: rec.scopes,
      status: effectiveStatus,
      expiresAt: rec.expiresAt,
      graceUntil: rec.graceUntil,
      lastUsedAt: rec.lastUsedAt,
      createdAt: rec.createdAt,
      rotatedFromId: rec.rotatedFromId,
    };
  }

  async listForTenant(tenantId: string): Promise<ApiKeyDTO[]> {
    const recs = await this.col
      .find({ tenantId })
      .sort({ createdAt: -1 })
      .toArray();
    return recs.map((r) => this.toDTO(r));
  }

  async findRecordsByPrefix(prefix: string): Promise<ApiKeyRecord[]> {
    return this.col.find({ prefix }).toArray();
  }

  async create(input: {
    tenantId: string;
    name: string;
    scopes: ApiKeyScope[];
    expiresInDays?: number | null;
    rotatedFromId?: string | null;
  }): Promise<ApiKeyCreateResponse> {
    const generated = generateApiKey(this.hmacSecret);
    const now = new Date();
    const expiresAt =
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(now.getTime() + input.expiresInDays * 86_400_000).toISOString()
        : null;

    const record: ApiKeyRecord = {
      id: `key_${crypto.randomBytes(6).toString("hex")}`,
      tenantId: input.tenantId,
      name: input.name,
      prefix: generated.prefix,
      last4: generated.last4,
      keyHash: generated.keyHash,
      scopes: input.scopes,
      status: "active",
      expiresAt,
      graceUntil: null,
      lastUsedAt: null,
      createdAt: now.toISOString(),
      rotatedFromId: input.rotatedFromId ?? null,
    };
    await this.col.insertOne(record);
    return {
      key: this.toDTO(record),
      plaintextKey: generated.plaintextKey,
    };
  }

  async rotate(
    tenantId: string,
    keyId: string,
    graceWindowSeconds?: number
  ): Promise<{ newKey: ApiKeyCreateResponse; oldKey: ApiKeyDTO }> {
    const existing = await this.col.findOne({ id: keyId, tenantId });
    if (!existing) {
      throw new AppError(404, "API_KEY_NOT_FOUND", "API key not found.");
    }
    if (existing.status === "revoked") {
      throw new AppError(409, "API_KEY_REVOKED", "Cannot rotate a revoked API key.");
    }
    const graceSec = graceWindowSeconds ?? this.defaultGraceSeconds;
    const graceUntil = new Date(Date.now() + graceSec * 1000).toISOString();

    const updatedOld = await this.col.findOneAndUpdate(
      { id: keyId, tenantId },
      {
        $set: {
          status: graceSec > 0 ? "rotating" : "revoked",
          graceUntil,
        },
      },
      { returnDocument: "after" }
    );

    const newKey = await this.create({
      tenantId,
      name: `${existing.name} (rotated)`,
      scopes: existing.scopes,
      rotatedFromId: existing.id,
    });

    return {
      newKey,
      oldKey: this.toDTO(updatedOld!),
    };
  }

  async revoke(tenantId: string, keyId: string): Promise<ApiKeyDTO> {
    const updated = await this.col.findOneAndUpdate(
      { id: keyId, tenantId },
      { $set: { status: "revoked", graceUntil: null } },
      { returnDocument: "after" }
    );
    if (!updated) {
      throw new AppError(404, "API_KEY_NOT_FOUND", "API key not found.");
    }
    return this.toDTO(updated);
  }

  async touchLastUsed(keyId: string): Promise<void> {
    try {
      await this.col.updateOne(
        { id: keyId },
        { $set: { lastUsedAt: new Date().toISOString() } }
      );
    } catch {
      // Non-critical telemetry update
    }
  }

  async countActiveForTenant(tenantId: string): Promise<number> {
    return this.col.countDocuments({
      tenantId,
      status: { $in: ["active", "rotating"] },
    });
  }
}
