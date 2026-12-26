import { describe, expect, it } from "vitest";
import type { Collection } from "mongodb";
import {
  assertTenantQueryHasScope,
  GuardedCollection,
  type TenantScopedDoc,
} from "../../src/db/guardedCollection.js";
import { TenantIsolationError } from "../../src/errors.js";

interface SampleDoc extends TenantScopedDoc {
  id: string;
  name: string;
}

function makeMockCollection() {
  const captured: { filter?: unknown; pipeline?: unknown } = {};
  const col = {
    collectionName: "workflows",
    find: (filter: unknown) => {
      captured.filter = filter;
      return { toArray: async () => [] };
    },
    findOne: async (filter: unknown) => {
      captured.filter = filter;
      return null;
    },
    insertOne: async () => ({ acknowledged: true, insertedId: "1" }),
    updateOne: async (filter: unknown) => {
      captured.filter = filter;
      return { modifiedCount: 0 };
    },
    aggregate: (pipeline: unknown) => {
      captured.pipeline = pipeline;
      return { toArray: async () => [] };
    },
  } as unknown as Collection<SampleDoc>;
  return { col, captured };
}

describe("Tenant Query Guard", () => {
  it("auto-injects tenantId on find/findOne/aggregate", async () => {
    const { col, captured } = makeMockCollection();
    const guarded = new GuardedCollection<SampleDoc>(col, "tnt_alpha");

    await guarded.find({ name: "Orders" });
    expect(captured.filter).toEqual({ name: "Orders", tenantId: "tnt_alpha" });

    await guarded.aggregate([{ $match: { name: "Orders" } }]);
    expect((captured.pipeline as Array<{ $match: unknown }>)[0]).toEqual({
      $match: { tenantId: "tnt_alpha" },
    });
  });

  it("throws when filter tries to spoof another tenantId or use operators", async () => {
    const { col } = makeMockCollection();
    const guarded = new GuardedCollection<SampleDoc>(col, "tnt_alpha");

    await expect(
      guarded.find({ tenantId: "tnt_beta" })
    ).rejects.toThrow(TenantIsolationError);

    await expect(
      guarded.find({ tenantId: { $ne: "tnt_alpha" } as unknown as string })
    ).rejects.toThrow(TenantIsolationError);

    await expect(
      guarded.insertOne({ id: "1", name: "Evil", tenantId: "tnt_beta" })
    ).rejects.toThrow(TenantIsolationError);

    await expect(
      guarded.updateOne({ id: "1" }, { $set: { tenantId: "tnt_beta" } })
    ).rejects.toThrow(TenantIsolationError);

    await expect(
      guarded.aggregate([{ $lookup: { from: "secret", localField: "a", foreignField: "b", as: "x" } }])
    ).rejects.toThrow(TenantIsolationError);
  });

  it("validates raw queries with assertTenantQueryHasScope", () => {
    expect(() => assertTenantQueryHasScope(undefined, "t1")).toThrow(TenantIsolationError);
    expect(() => assertTenantQueryHasScope({}, "t1")).toThrow(TenantIsolationError);
    expect(() => assertTenantQueryHasScope({ tenantId: "t2" }, "t1")).toThrow(TenantIsolationError);
    expect(() => assertTenantQueryHasScope({ tenantId: "t1" }, "t1")).not.toThrow();
  });
});
