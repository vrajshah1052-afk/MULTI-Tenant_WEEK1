import {
  type Collection,
  type CountDocumentsOptions,
  type DeleteOptions,
  type Document,
  type Filter,
  type FindOneAndUpdateOptions,
  type FindOptions,
  type InsertOneOptions,
  type OptionalUnlessRequiredId,
  type UpdateFilter,
  type UpdateOptions,
  type WithId,
} from "mongodb";
import { TenantIsolationError } from "../errors.js";

export interface TenantScopedDoc extends Document {
  tenantId: string;
}

/**
 * Ensures the caller provided a valid non-empty tenantId and did NOT attempt to
 * bypass tenant scoping via a mismatched tenantId or Mongo operator ($ne, $in, $or, etc.).
 */
function assertSafeTenantFilter(
  tenantId: string,
  filter: Record<string, unknown> | undefined
): void {
  if (!tenantId || typeof tenantId !== "string" || tenantId.trim().length === 0) {
    throw new TenantIsolationError("Query rejected: missing or empty tenantId.");
  }
  if (!filter) return;

  if ("$or" in filter || "$nor" in filter || "$where" in filter) {
    // Allow $or only if caller didn't reference tenantId inside any branch
    const serialized = JSON.stringify(filter);
    if (serialized.includes('"tenantId"')) {
      throw new TenantIsolationError(
        "Query rejected: filter cannot reference tenantId inside logical operators ($or/$nor/$where)."
      );
    }
  }

  if ("tenantId" in filter) {
    const provided = filter.tenantId;
    if (typeof provided !== "string" || provided !== tenantId) {
      throw new TenantIsolationError(
        "Query rejected: attempted cross-tenant filter or operator on tenantId.",
        { expectedTenantId: tenantId }
      );
    }
  }
}

export class GuardedCollection<T extends TenantScopedDoc> {
  public readonly tenantId: string;
  private readonly collection: Collection<T>;

  constructor(collection: Collection<T>, tenantId: string) {
    if (!tenantId || typeof tenantId !== "string" || tenantId.trim().length === 0) {
      throw new TenantIsolationError(
        "GuardedCollection requires a non-empty tenantId."
      );
    }
    this.collection = collection;
    this.tenantId = tenantId;
  }

  public get collectionName(): string {
    return this.collection.collectionName;
  }

  private scopeFilter(filter?: Filter<T>): Filter<T> {
    assertSafeTenantFilter(
      this.tenantId,
      filter as Record<string, unknown> | undefined
    );
    return {
      ...(filter ?? {}),
      tenantId: this.tenantId,
    } as Filter<T>;
  }

  private scopeDoc(doc: Omit<T, "tenantId"> & { tenantId?: string }): T {
    if (doc.tenantId !== undefined && doc.tenantId !== this.tenantId) {
      throw new TenantIsolationError(
        "Insert rejected: document tenantId does not match scoped tenant.",
        { expectedTenantId: this.tenantId, gotTenantId: doc.tenantId }
      );
    }
    return { ...doc, tenantId: this.tenantId } as T;
  }

  async find(filter?: Filter<T>, options?: FindOptions<T>): Promise<WithId<T>[]> {
    return this.collection.find(this.scopeFilter(filter), options).toArray();
  }

  async findOne(
    filter?: Filter<T>,
    options?: FindOptions<T>
  ): Promise<WithId<T> | null> {
    return this.collection.findOne(this.scopeFilter(filter), options);
  }

  async countDocuments(
    filter?: Filter<T>,
    options?: CountDocumentsOptions
  ): Promise<number> {
    return this.collection.countDocuments(this.scopeFilter(filter), options);
  }

  async insertOne(
    doc: Omit<T, "tenantId"> & { tenantId?: string },
    options?: InsertOneOptions
  ) {
    const scoped = this.scopeDoc(doc);
    return this.collection.insertOne(
      scoped as OptionalUnlessRequiredId<T>,
      options
    );
  }

  async insertMany(docs: Array<Omit<T, "tenantId"> & { tenantId?: string }>) {
    const scoped = docs.map((d) =>
      this.scopeDoc(d) as OptionalUnlessRequiredId<T>
    );
    return this.collection.insertMany(scoped);
  }

  async updateOne(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options?: UpdateOptions
  ) {
    this.assertUpdateCannotMutateTenant(update);
    return this.collection.updateOne(this.scopeFilter(filter), update, options);
  }

  async updateMany(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options?: UpdateOptions
  ) {
    this.assertUpdateCannotMutateTenant(update);
    return this.collection.updateMany(this.scopeFilter(filter), update, options);
  }

  async findOneAndUpdate(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options?: FindOneAndUpdateOptions
  ) {
    this.assertUpdateCannotMutateTenant(update);
    return this.collection.findOneAndUpdate(
      this.scopeFilter(filter),
      update,
      options ?? { returnDocument: "after" }
    );
  }

  async deleteOne(filter: Filter<T>, options?: DeleteOptions) {
    return this.collection.deleteOne(this.scopeFilter(filter), options);
  }

  async deleteMany(filter: Filter<T>, options?: DeleteOptions) {
    return this.collection.deleteMany(this.scopeFilter(filter), options);
  }

  async aggregate<R extends Document = Document>(
    pipeline: Document[]
  ): Promise<R[]> {
    // Reject any pipeline stage attempting to bypass tenantId via $match or $lookup
    for (const stage of pipeline) {
      if ("$match" in stage && stage.$match) {
        assertSafeTenantFilter(
          this.tenantId,
          stage.$match as Record<string, unknown>
        );
      }
      if ("$lookup" in stage) {
        throw new TenantIsolationError(
          "Aggregate rejected: unscoped $lookup is forbidden on tenant-guarded collections."
        );
      }
    }
    const scopedPipeline: Document[] = [
      { $match: { tenantId: this.tenantId } },
      ...pipeline,
    ];
    return this.collection.aggregate<R>(scopedPipeline).toArray();
  }

  /**
   * Defense-in-depth guard: prevents $set / $unset / $rename from changing tenantId.
   */
  private assertUpdateCannotMutateTenant(update: UpdateFilter<T>): void {
    const u = update as Record<string, Record<string, unknown> | undefined>;
    for (const op of ["$set", "$unset", "$rename", "$setOnInsert"]) {
      const target = u[op];
      if (!target || typeof target !== "object") continue;
      if ("tenantId" in target) {
        if (op === "$set" || op === "$setOnInsert") {
          if (target.tenantId !== this.tenantId) {
            throw new TenantIsolationError(
              `Update rejected: cannot mutate tenantId via ${op}.`
            );
          }
        } else {
          throw new TenantIsolationError(
            `Update rejected: cannot alter tenantId via ${op}.`
          );
        }
      }
    }
  }

  /**
   * Exposed solely for index management during startup/migration.
   */
  get rawIndexes(): Collection<T> {
    return this.collection;
  }
}

/**
 * Utility guard exported for unit tests & strict callers verifying arbitrary raw query objects.
 */
export function assertTenantQueryHasScope(
  query: Record<string, unknown> | undefined,
  expectedTenantId: string
): void {
  if (!query || typeof query.tenantId !== "string" || query.tenantId !== expectedTenantId) {
    throw new TenantIsolationError(
      "Escaped query rejected: missing or mismatched tenantId scope.",
      { expectedTenantId }
    );
  }
}
