import "dotenv/config";
import {
  ALL_API_KEY_SCOPES,
  SagaCompensationPolicy,
  type WorkflowGraphInput,
} from "@flowcraft/shared";
import { loadConfig } from "../config.js";
import { createLogger } from "../logger.js";
import { connectDatabase } from "../db/connection.js";
import { TenantRepository } from "../repositories/tenantRepo.js";
import { ApiKeyRepository } from "../repositories/apiKeyRepo.js";
import { WorkflowRepository } from "../repositories/workflowRepo.js";
import { AuditRepository } from "../repositories/auditRepo.js";
import { RunRepository } from "../repositories/runRepo.js";
import { StateMachineEngine } from "../engine/stateMachine.js";
import { EngineMetrics } from "../engine/metrics.js";
import {
  buildOrderFulfilmentGraph,
  ORDER_FULFILMENT_NAME,
} from "../services/orderSagaTemplate.js";

const ONBOARDING_GRAPH: WorkflowGraphInput = {
  nodes: [
    {
      id: "s1",
      type: "start",
      position: { x: 100, y: 180 },
      data: { label: "Signup Event", triggerType: "webhook", webhookPath: "/hooks/signup" },
    },
    {
      id: "t1",
      type: "task",
      position: { x: 360, y: 180 },
      data: {
        label: "Send Welcome Email",
        taskKind: "notify",
        timeoutMs: 5000,
        retries: 2,
        retryBackoffMs: 500,
        config: {
          channel: "email",
          recipient: "{{input.email}}",
          template: "Welcome to Flowcraft!",
        },
      },
    },
    {
      id: "t2",
      type: "task",
      position: { x: 640, y: 180 },
      data: {
        label: "Wait 24 Hours",
        taskKind: "delay",
        timeoutMs: 10000,
        retries: 0,
        retryBackoffMs: 0,
        config: { durationMs: 86400000, unit: "h" },
      },
    },
    {
      id: "e_done",
      type: "end",
      position: { x: 920, y: 180 },
      data: { label: "Onboarded", outcome: "success" },
    },
  ],
  edges: [
    { id: "oe1", source: "s1", target: "t1" },
    { id: "oe2", source: "t1", target: "t2" },
    { id: "oe3", source: "t2", target: "e_done" },
  ],
};

const INVALID_CYCLE_GRAPH: WorkflowGraphInput = {
  nodes: [
    {
      id: "cs",
      type: "start",
      position: { x: 80, y: 180 },
      data: { label: "Start Sync", triggerType: "schedule", scheduleCron: "*/5 * * * *" },
    },
    {
      id: "ca",
      type: "task",
      position: { x: 340, y: 120 },
      data: {
        label: "Fetch Delta",
        taskKind: "http",
        timeoutMs: 5000,
        retries: 1,
        retryBackoffMs: 250,
        config: { method: "GET", url: "https://sync.internal/delta", headers: {} },
      },
    },
    {
      id: "cb",
      type: "condition",
      position: { x: 600, y: 120 },
      data: {
        label: "Has More?",
        expression: "output.hasMore === true",
      },
    },
    {
      id: "orphan_node",
      type: "task",
      position: { x: 460, y: 340 },
      data: {
        label: "Unconnected Cleanup",
        taskKind: "transform",
        timeoutMs: 2000,
        retries: 0,
        retryBackoffMs: 0,
        config: { language: "javascript", expression: "" },
      },
    },
    {
      id: "ce",
      type: "end",
      position: { x: 880, y: 180 },
      data: { label: "Done", outcome: "success" },
    },
  ],
  edges: [
    { id: "ce1", source: "cs", target: "ca" },
    { id: "ce2", source: "ca", target: "cb" },
    { id: "ce3", source: "cb", target: "ca", sourceHandle: "true", label: "true" },
  ],
};

async function seedSampleRuns(
  tenant: Awaited<ReturnType<TenantRepository["create"]>>,
  workflowRepo: WorkflowRepository,
  runRepo: RunRepository,
  stateMachine: StateMachineEngine
) {
  const existing = await runRepo.listRuns(tenant, { limit: 1 });
  if (existing.total > 0) return;

  const wfs = await workflowRepo.list(tenant);
  const sagaWf = wfs.find((w) => w.name === ORDER_FULFILMENT_NAME);
  if (!sagaWf) return;
  const versions = await workflowRepo.listVersions(tenant, sagaWf.id);
  const v = versions[0];
  if (!v) return;

  // 1. Sample COMPLETED run
  const r1 = await runRepo.createRun({
    tenant,
    workflowId: sagaWf.id,
    workflowName: sagaWf.name,
    versionId: v.id,
    versionNumber: v.versionNumber,
    graph: v.executionGraph,
    compensationPolicy: sagaWf.compensationPolicy,
    input: { orderId: "ORD-1001", sku: "SKU-PRO", amount: 199.0, customerEmail: "alice@example.com" },
    trigger: { type: "event", eventType: "order.placed" },
    idempotencyKey: `seed:${tenant.id}:completed`,
    skipPlanConcurrencyCheck: true,
  });
  await stateMachine.transitionRun({
    tenant,
    runId: r1.run.id,
    from: "PENDING",
    to: "RUNNING",
    set: { startedAt: new Date(Date.now() - 4000).toISOString() },
  });
  for (const [idx, nodeId] of v.executionGraph.topologicalOrder.entries()) {
    await stateMachine.transitionStep({
      tenant,
      runId: r1.run.id,
      nodeId,
      from: "PENDING",
      to: "RUNNING",
      set: { attempt: 1, startedAt: new Date(Date.now() - 3500 + idx * 300).toISOString() },
    });
    await stateMachine.transitionStep({
      tenant,
      runId: r1.run.id,
      nodeId,
      from: "RUNNING",
      to: "SUCCEEDED",
      set: {
        output: { ok: true, step: nodeId },
        endedAt: new Date(Date.now() - 3300 + idx * 300).toISOString(),
        completionSeq: idx + 1,
      },
    });
  }
  await stateMachine.transitionRun({
    tenant,
    runId: r1.run.id,
    from: "RUNNING",
    to: "COMPLETED",
    set: { output: { outcome: "success" }, endedAt: new Date(Date.now() - 1200).toISOString() },
  });

  // 2. Sample COMPENSATED run (Payment failed -> Inventory released)
  const r2 = await runRepo.createRun({
    tenant,
    workflowId: sagaWf.id,
    workflowName: sagaWf.name,
    versionId: v.id,
    versionNumber: v.versionNumber,
    graph: v.executionGraph,
    compensationPolicy: sagaWf.compensationPolicy,
    input: { orderId: "ORD-1002", sku: "SKU-PRO", amount: 540.0, customerEmail: "bob@example.com" },
    trigger: { type: "manual" },
    idempotencyKey: `seed:${tenant.id}:compensated`,
    skipPlanConcurrencyCheck: true,
  });
  await stateMachine.transitionRun({ tenant, runId: r2.run.id, from: "PENDING", to: "RUNNING", set: { startedAt: new Date(Date.now() - 9000).toISOString() } });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "start_order", from: "PENDING", to: "RUNNING", set: { attempt: 1 } });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "start_order", from: "RUNNING", to: "SUCCEEDED", set: { completionSeq: 1 } });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "reserve_inventory", from: "PENDING", to: "RUNNING", set: { attempt: 1 } });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "reserve_inventory", from: "RUNNING", to: "SUCCEEDED", set: { output: { reservationId: "rsv_seed02" }, completionSeq: 2 } });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "charge_payment", from: "PENDING", to: "RUNNING", set: { attempt: 2 } });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "charge_payment", from: "RUNNING", to: "FAILED", set: { error: "HTTP 503: Chaos injected failure at /payments/charge" } });
  await stateMachine.transitionRun({ tenant, runId: r2.run.id, from: "RUNNING", to: "FAILED", set: { error: "Payment gateway 503" } });
  await stateMachine.transitionRun({ tenant, runId: r2.run.id, from: "FAILED", to: "COMPENSATING" });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "reserve_inventory", from: "SUCCEEDED", to: "COMPENSATING", set: { "compensation.status": "COMPENSATING" } });
  await stateMachine.transitionStep({ tenant, runId: r2.run.id, nodeId: "reserve_inventory", from: "COMPENSATING", to: "COMPENSATED", set: { "compensation.status": "COMPENSATED", "compensation.attempts": 1 } });
  await stateMachine.transitionRun({ tenant, runId: r2.run.id, from: "COMPENSATING", to: "COMPENSATED", set: { endedAt: new Date(Date.now() - 7200).toISOString() } });

  // 3. Sample COMPENSATION_FAILED run (requires manual intervention)
  const r3 = await runRepo.createRun({
    tenant,
    workflowId: sagaWf.id,
    workflowName: sagaWf.name,
    versionId: v.id,
    versionNumber: v.versionNumber,
    graph: v.executionGraph,
    compensationPolicy: sagaWf.compensationPolicy,
    input: { orderId: "ORD-1003", sku: "SKU-ENT", amount: 1200.0, customerEmail: "carol@example.com" },
    trigger: { type: "manual" },
    idempotencyKey: `seed:${tenant.id}:comp_failed`,
    skipPlanConcurrencyCheck: true,
  });
  await stateMachine.transitionRun({ tenant, runId: r3.run.id, from: "PENDING", to: "RUNNING", set: { startedAt: new Date(Date.now() - 15000).toISOString() } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "start_order", from: "PENDING", to: "RUNNING", set: { attempt: 1 } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "start_order", from: "RUNNING", to: "SUCCEEDED", set: { completionSeq: 1 } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "reserve_inventory", from: "PENDING", to: "RUNNING", set: { attempt: 1 } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "reserve_inventory", from: "RUNNING", to: "SUCCEEDED", set: { output: { reservationId: "rsv_seed03" }, completionSeq: 2 } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "charge_payment", from: "PENDING", to: "RUNNING", set: { attempt: 1 } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "charge_payment", from: "RUNNING", to: "SUCCEEDED", set: { output: { paymentId: "pay_seed03" }, completionSeq: 3 } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "create_shipment", from: "PENDING", to: "RUNNING", set: { attempt: 2 } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "create_shipment", from: "RUNNING", to: "FAILED", set: { error: "Shipping API timed out" } });
  await stateMachine.transitionRun({ tenant, runId: r3.run.id, from: "RUNNING", to: "FAILED", set: { error: "Shipment creation timed out" } });
  await stateMachine.transitionRun({ tenant, runId: r3.run.id, from: "FAILED", to: "COMPENSATING" });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "charge_payment", from: "SUCCEEDED", to: "COMPENSATING", set: { "compensation.status": "COMPENSATING" } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "charge_payment", from: "COMPENSATING", to: "COMPENSATION_FAILED", set: { "compensation.status": "COMPENSATION_FAILED", "compensation.attempts": 2, "compensation.error": "HTTP 503: Refund endpoint unavailable" } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "reserve_inventory", from: "SUCCEEDED", to: "COMPENSATING", set: { "compensation.status": "COMPENSATING" } });
  await stateMachine.transitionStep({ tenant, runId: r3.run.id, nodeId: "reserve_inventory", from: "COMPENSATING", to: "COMPENSATED", set: { "compensation.status": "COMPENSATED", "compensation.attempts": 1 } });
  await stateMachine.transitionRun({ tenant, runId: r3.run.id, from: "COMPENSATING", to: "COMPENSATION_FAILED", set: { requiresManualIntervention: true, error: "Refund failed after retries — manual intervention required", endedAt: new Date(Date.now() - 12000).toISOString() } });
}

async function seed() {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const db = await connectDatabase(config, logger);

  try {
    const tenantRepo = new TenantRepository(db.controlDb, db.strategies);
    const apiKeyRepo = new ApiKeyRepository(
      db.controlDb,
      config.API_KEY_HMAC_SECRET,
      config.API_KEY_GRACE_WINDOW_SECONDS
    );
    const workflowRepo = new WorkflowRepository(db.strategies);
    const auditRepo = new AuditRepository(db.strategies);
    const metrics = new EngineMetrics();
    const stateMachine = new StateMachineEngine(db.strategies, db.supportsTransactions);
    const runRepo = new RunRepository(db.strategies, stateMachine, metrics);

    const sagaGraph = buildOrderFulfilmentGraph(config.MOCK_PARTNERS_URL);

    // Week 2 demo tenants including acme-shared & globex-dedicated (DB: tenant_globex)
    const demoTenants = [
      {
        id: "tnt_acme_shared",
        slug: "acme-shared",
        name: "Acme Shared (Discriminator)",
        isolationMode: "discriminator" as const,
        planTier: "enterprise" as const,
      },
      {
        id: "globex",
        slug: "globex-dedicated",
        name: "Globex Dedicated (tenant_globex)",
        isolationMode: "dedicated-db" as const,
        planTier: "enterprise" as const,
      },
      {
        id: "tnt_orbit",
        slug: "orbit-labs",
        name: "Orbit Labs (Free)",
        isolationMode: "discriminator" as const,
        planTier: "free" as const,
      },
    ];

    console.log("\n=== Seeding Flowcraft Week 2 Demo Environment ===\n");

    for (const def of demoTenants) {
      let tenant = await tenantRepo.findByIdOrSlug(def.slug);
      if (!tenant) {
        tenant = await tenantRepo.create(def);
        console.log(`Created tenant: ${tenant.name} [${tenant.isolationMode}] (${tenant.databaseName})`);
      } else {
        console.log(`Tenant exists:  ${tenant.name} [${tenant.isolationMode}] (${tenant.databaseName})`);
      }

      const existingWfs = await workflowRepo.list(tenant);
      let hasOrderSaga = existingWfs.some((w) => w.name === ORDER_FULFILMENT_NAME);
      if (!hasOrderSaga) {
        const orderWf = await workflowRepo.create(tenant, {
          name: ORDER_FULFILMENT_NAME,
          description: "Reference Saga: Reserve Inventory → Charge Payment → Create Shipment → Notify with reverse-order rollback.",
          tags: ["saga", "reference", "week2"],
          compensationPolicy: SagaCompensationPolicy.BACKWARD_RECOVERY,
          draft: sagaGraph,
        });
        const pub = await workflowRepo.publish(
          tenant,
          orderWf.id,
          "seed-script",
          "Week 2 Reference Order Fulfilment Saga"
        );
        console.log(`  Published ${ORDER_FULFILMENT_NAME} v${pub.version.versionNumber} (hash ${pub.version.hash.slice(0, 12)}…)`);
        hasOrderSaga = true;
      }

      if (existingWfs.length === 0) {
        await workflowRepo.create(tenant, {
          name: "Customer Onboarding",
          description: "Sends welcome email and waits 24h before marking onboarding complete.",
          tags: ["growth", "email"],
          compensationPolicy: SagaCompensationPolicy.FORWARD_RETRY,
          draft: ONBOARDING_GRAPH,
        });

        await workflowRepo.create(tenant, {
          name: "Broken Delta Sync (Demo Invalid)",
          description: "Intentionally contains a cycle, missing false branch, orphan node, and empty config.",
          tags: ["demo", "invalid"],
          compensationPolicy: SagaCompensationPolicy.NONE,
          draft: INVALID_CYCLE_GRAPH,
        });

        await auditRepo.record(tenant, {
          actor: "seed-script",
          actorType: "system",
          action: "tenant.seeded",
          resourceType: "tenant",
          resourceId: tenant.id,
          metadata: { week: 2 },
          requestId: null,
        });
      }

      if (hasOrderSaga) {
        await seedSampleRuns(tenant, workflowRepo, runRepo, stateMachine);
      }

      const keys = await apiKeyRepo.listForTenant(tenant.id);
      if (keys.length === 0) {
        const created = await apiKeyRepo.create({
          tenantId: tenant.id,
          name: `${tenant.slug} primary key`,
          scopes: ALL_API_KEY_SCOPES,
          expiresInDays: 90,
        });
        console.log(`  Demo API Key (save once): ${created.plaintextKey}`);
      }
    }

    console.log("\n=== Seed complete ===\n");
  } finally {
    await db.close();
  }
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
