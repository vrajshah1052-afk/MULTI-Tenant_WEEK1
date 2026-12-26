import crypto from "node:crypto";
import type {
  IsolationMode,
  LeakTestAssertion,
  LeakTestReport,
} from "@flowcraft/shared";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";
import { TenantIsolationError } from "../errors.js";

interface ProbeDoc {
  tenantId: string;
  probeId: string;
  secretPayload: string;
}

/**
 * Executes live cross-tenant isolation probes under BOTH discriminator and dedicated-db modes,
 * cleaning up all synthetic probe documents afterwards.
 */
export async function runCrossTenantLeakSuite(
  strategies: TenantStrategyRegistry
): Promise<LeakTestReport> {
  const started = performance.now();
  const assertions: LeakTestAssertion[] = [];
  const modes: IsolationMode[] = ["discriminator", "dedicated-db"];

  for (const mode of modes) {
    const suffix = crypto.randomBytes(4).toString("hex");
    const tenantA = { id: `leak_a_${suffix}` };
    const tenantB = { id: `leak_b_${suffix}` };
    const strategy = strategies.forMode(mode);
    const colA = await strategy.getCollection<ProbeDoc>(tenantA, "workflows");
    const colB = await strategy.getCollection<ProbeDoc>(tenantB, "workflows");
    const probeId = `probe_${suffix}`;

    try {
      await colA.insertOne({
        probeId,
        secretPayload: "TOP_SECRET_A",
      });

      // 1. Read isolation
      let t = performance.now();
      const bReadsA = await colB.findOne({ probeId });
      assertions.push({
        name: "Tenant B cannot read Tenant A record",
        mode,
        passed: bReadsA === null,
        detail:
          bReadsA === null
            ? "findOne returned null as expected."
            : "LEAK DETECTED: Tenant B read Tenant A document!",
        durationMs: Math.round((performance.now() - t) * 100) / 100,
      });

      // 2. Enumeration isolation
      t = performance.now();
      const bList = await colB.find({});
      const leakedInList = bList.some((d) => d.probeId === probeId);
      assertions.push({
        name: "Tenant B cannot enumerate Tenant A records",
        mode,
        passed: !leakedInList,
        detail: !leakedInList
          ? `Enumeration scoped cleanly (${bList.length} visible docs for B).`
          : "LEAK DETECTED: Tenant A document appeared in Tenant B listing!",
        durationMs: Math.round((performance.now() - t) * 100) / 100,
      });

      // 3. Write/update isolation
      t = performance.now();
      const updRes = await colB.updateOne(
        { probeId },
        { $set: { secretPayload: "TAMPERED_BY_B" } }
      );
      const aAfterUpdate = await colA.findOne({ probeId });
      const writeIsolated =
        updRes.modifiedCount === 0 &&
        aAfterUpdate?.secretPayload === "TOP_SECRET_A";
      assertions.push({
        name: "Tenant B cannot overwrite Tenant A record",
        mode,
        passed: writeIsolated,
        detail: writeIsolated
          ? "updateOne matched 0 docs; Tenant A payload intact."
          : "LEAK DETECTED: Tenant B mutated Tenant A document!",
        durationMs: Math.round((performance.now() - t) * 100) / 100,
      });

      // 4. Delete isolation
      t = performance.now();
      const delRes = await colB.deleteOne({ probeId });
      const aAfterDel = await colA.findOne({ probeId });
      const deleteIsolated = delRes.deletedCount === 0 && aAfterDel !== null;
      assertions.push({
        name: "Tenant B cannot delete Tenant A record",
        mode,
        passed: deleteIsolated,
        detail: deleteIsolated
          ? "deleteOne removed 0 docs; Tenant A document preserved."
          : "LEAK DETECTED: Tenant B deleted Tenant A document!",
        durationMs: Math.round((performance.now() - t) * 100) / 100,
      });

      // 5. Query-guard throw on explicit cross-tenant filter escape
      t = performance.now();
      let threwOnEscape = false;
      try {
        await colB.find({ tenantId: tenantA.id } as Record<string, unknown>);
      } catch (err) {
        threwOnEscape = err instanceof TenantIsolationError;
      }
      assertions.push({
        name: "Repository guard throws on explicit tenantId spoof",
        mode,
        passed: threwOnEscape,
        detail: threwOnEscape
          ? "TenantIsolationError thrown immediately before DB call."
          : "GUARD FAILURE: cross-tenant filter did not throw!",
        durationMs: Math.round((performance.now() - t) * 100) / 100,
      });

      // 6. Aggregate pipeline scoping
      t = performance.now();
      const aggRes = await colB.aggregate([
        { $match: { probeId } },
      ]);
      assertions.push({
        name: "Aggregation pipeline auto-injects tenantId $match",
        mode,
        passed: aggRes.length === 0,
        detail:
          aggRes.length === 0
            ? "Aggregate returned 0 rows for Tenant B."
            : "LEAK DETECTED: aggregation returned Tenant A rows!",
        durationMs: Math.round((performance.now() - t) * 100) / 100,
      });
    } finally {
      await colA.deleteMany({ probeId });
      await colB.deleteMany({ probeId });
      if (mode === "dedicated-db") {
        const dbA = await strategy.getDb(tenantA);
        const dbB = await strategy.getDb(tenantB);
        await dbA.dropDatabase().catch(() => undefined);
        await dbB.dropDatabase().catch(() => undefined);
      }
    }
  }

  return {
    overallPassed: assertions.every((a) => a.passed),
    ranAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    assertions,
  };
}
