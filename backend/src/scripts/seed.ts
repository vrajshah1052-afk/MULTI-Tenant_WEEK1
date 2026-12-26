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

const ORDER_SAGA_GRAPH: WorkflowGraphInput = {
  nodes: [
    {
      id: "start_order",
      type: "start",
      position: { x: 80, y: 200 },
      data: {
        label: "Order Placed",
        triggerType: "webhook",
        webhookPath: "/hooks/orders",
      },
    },
    {
      id: "task_reserve",
      type: "task",
      position: { x: 320, y: 200 },
      data: {
        label: "Reserve Inventory",
        taskKind: "http",
        timeoutMs: 8000,
        retries: 3,
        retryBackoffMs: 500,
        compensateAction: "releaseInventory",
        config: {
          method: "POST",
          url: "https://inventory.internal/v1/reserve",
          headers: { "Content-Type": "application/json" },
          bodyTemplate: '{"orderId": "{{input.orderId}}"}',
        },
      },
    },
    {
      id: "cond_risk",
      type: "condition",
      position: { x: 580, y: 200 },
      data: {
        label: "High Risk?",
        expression: "input.amount > 1000 || input.riskScore >= 0.7",
        trueLabel: "Manual Review",
        falseLabel: "Auto Charge",
      },
    },
    {
      id: "task_review",
      type: "task",
      position: { x: 860, y: 80 },
      data: {
        label: "Notify Fraud Team",
        taskKind: "notify",
        timeoutMs: 5000,
        retries: 2,
        retryBackoffMs: 1000,
        config: {
          channel: "slack",
          recipient: "#fraud-ops",
          template: "Review order {{input.orderId}} (${{input.amount}})",
        },
      },
    },
    {
      id: "task_charge",
      type: "task",
      position: { x: 860, y: 310 },
      data: {
        label: "Charge Payment",
        taskKind: "http",
        timeoutMs: 10000,
        retries: 3,
        retryBackoffMs: 1000,
        compensateAction: "refundPayment",
        config: {
          method: "POST",
          url: "https://payments.internal/v1/charge",
          headers: { "Content-Type": "application/json" },
        },
      },
    },
    {
      id: "task_enrich",
      type: "task",
      position: { x: 1120, y: 310 },
      data: {
        label: "Build Receipt",
        taskKind: "transform",
        timeoutMs: 3000,
        retries: 0,
        retryBackoffMs: 0,
        config: {
          language: "jsonata",
          expression: "{ \"orderId\": input.orderId, \"charged\": true }",
        },
      },
    },
    {
      id: "end_ok",
      type: "end",
      position: { x: 1380, y: 310 },
      data: { label: "Fulfilled", outcome: "success" },
    },
    {
      id: "end_hold",
      type: "end",
      position: { x: 1120, y: 80 },
      data: { label: "Held for Review", outcome: "cancelled" },
    },
  ],
  edges: [
    { id: "e1", source: "start_order", target: "task_reserve" },
    { id: "e2", source: "task_reserve", target: "cond_risk" },
    {
      id: "e3",
      source: "cond_risk",
      target: "task_review",
      sourceHandle: "true",
      label: "true",
    },
    {
      id: "e4",
      source: "cond_risk",
      target: "task_charge",
      sourceHandle: "false",
      label: "false",
    },
    { id: "e5", source: "task_review", target: "end_hold" },
    { id: "e6", source: "task_charge", target: "task_enrich" },
    { id: "e7", source: "task_enrich", target: "end_ok" },
  ],
};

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
    // Missing false branch & creates a cycle back to ca!
    { id: "ce3", source: "cb", target: "ca", sourceHandle: "true", label: "true" },
  ],
};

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

    const demoTenants = [
      {
        id: "tnt_acme",
        slug: "acme",
        name: "Acme Commerce",
        isolationMode: "discriminator" as const,
        planTier: "pro" as const,
      },
      {
        id: "tnt_nexus",
        slug: "nexus-bank",
        name: "Nexus Bank (Dedicated)",
        isolationMode: "dedicated-db" as const,
        planTier: "enterprise" as const,
      },
      {
        id: "tnt_orbit",
        slug: "orbit-labs",
        name: "Orbit Labs",
        isolationMode: "discriminator" as const,
        planTier: "free" as const,
      },
    ];

    console.log("\n=== Seeding Flowcraft Demo Environment ===\n");

    for (const def of demoTenants) {
      let tenant = await tenantRepo.findByIdOrSlug(def.slug);
      if (!tenant) {
        tenant = await tenantRepo.create(def);
        console.log(`Created tenant: ${tenant.name} [${tenant.isolationMode}] (${tenant.databaseName})`);
      } else {
        console.log(`Tenant exists:  ${tenant.name} [${tenant.isolationMode}]`);
      }

      const existingWfs = await workflowRepo.list(tenant);
      if (existingWfs.length === 0) {
        const orderWf = await workflowRepo.create(tenant, {
          name: "Order Fulfillment Saga",
          description: "Reserves inventory, evaluates fraud risk, charges payment with rollback compensation.",
          tags: ["saga", "commerce", "payments"],
          compensationPolicy: SagaCompensationPolicy.BACKWARD_RECOVERY,
          draft: ORDER_SAGA_GRAPH,
        });
        await workflowRepo.publish(tenant, orderWf.id, "seed-script", "Initial production release");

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
          metadata: { workflowsCreated: 3 },
          requestId: null,
        });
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
