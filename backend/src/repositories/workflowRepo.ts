import crypto from "node:crypto";
import {
  GRAPH_SCHEMA_VERSION,
  SagaCompensationPolicy,
  validateWorkflowGraph,
  type ExecutionGraph,
  type TenantDTO,
  type WorkflowDTO,
  type WorkflowGraphInput,
  type WorkflowRunStub,
  type WorkflowStatus,
  type WorkflowTriggerDef,
  type WorkflowVersionDTO,
} from "@flowcraft/shared";
import type { TenantStrategyRegistry } from "../db/tenantStrategy.js";
import type { TenantScopedDoc } from "../db/guardedCollection.js";
import { AppError } from "../errors.js";

interface WorkflowDoc extends TenantScopedDoc {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  tags: string[];
  status: WorkflowStatus;
  graphSchemaVersion?: number;
  triggers?: WorkflowTriggerDef[];
  draft: WorkflowGraphInput;
  validationValid: boolean;
  validationErrorCount: number;
  latestVersion: number;
  latestVersionHash: string | null;
  compensationPolicy: SagaCompensationPolicy;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

interface WorkflowVersionDoc extends TenantScopedDoc {
  id: string;
  tenantId: string;
  workflowId: string;
  versionNumber: number;
  graphSchemaVersion?: number;
  triggers?: WorkflowTriggerDef[];
  notes: string;
  executionGraph: ExecutionGraph;
  hash: string;
  publishedBy: string;
  createdAt: string;
}

interface WorkflowRunDoc extends WorkflowRunStub, TenantScopedDoc {}

function defaultDraft(): WorkflowGraphInput {
  return {
    nodes: [
      {
        id: "start_1",
        type: "start",
        position: { x: 80, y: 180 },
        data: { label: "Start", triggerType: "manual" },
      },
      {
        id: "end_1",
        type: "end",
        position: { x: 460, y: 180 },
        data: { label: "Complete", outcome: "success" },
      },
    ],
    edges: [
      {
        id: "e_start_1_end_1",
        source: "start_1",
        target: "end_1",
      },
    ],
  };
}

export class WorkflowRepository {
  private readonly strategies: TenantStrategyRegistry;

  constructor(strategies: TenantStrategyRegistry) {
    this.strategies = strategies;
  }

  private async col(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<WorkflowDoc>(tenant, "workflows");
  }

  private async versionCol(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<WorkflowVersionDoc>(tenant, "workflow_versions");
  }

  private async runCol(tenant: TenantDTO) {
    return this.strategies
      .forTenant(tenant)
      .getCollection<WorkflowRunDoc>(tenant, "workflow_runs");
  }

  private toDTO(doc: WorkflowDoc): WorkflowDTO {
    return {
      id: doc.id,
      tenantId: doc.tenantId,
      name: doc.name,
      description: doc.description,
      tags: doc.tags,
      status: doc.status,
      graphSchemaVersion: doc.graphSchemaVersion ?? GRAPH_SCHEMA_VERSION,
      triggers: doc.triggers ?? [],
      draft: doc.draft,
      validationValid: doc.validationValid,
      validationErrorCount: doc.validationErrorCount,
      latestVersion: doc.latestVersion,
      latestVersionHash: doc.latestVersionHash,
      compensationPolicy: doc.compensationPolicy,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      publishedAt: doc.publishedAt,
    };
  }

  private toVersionDTO(doc: WorkflowVersionDoc): WorkflowVersionDTO {
    return {
      id: doc.id,
      tenantId: doc.tenantId,
      workflowId: doc.workflowId,
      versionNumber: doc.versionNumber,
      graphSchemaVersion: doc.graphSchemaVersion ?? GRAPH_SCHEMA_VERSION,
      triggers: doc.triggers ?? [],
      notes: doc.notes,
      executionGraph: doc.executionGraph,
      hash: doc.hash,
      publishedBy: doc.publishedBy,
      createdAt: doc.createdAt,
    };
  }

  async list(tenant: TenantDTO): Promise<WorkflowDTO[]> {
    const col = await this.col(tenant);
    const docs = await col.find({}, { sort: { updatedAt: -1 } });
    return docs.map((d) => this.toDTO(d));
  }

  async getById(tenant: TenantDTO, id: string): Promise<WorkflowDTO | null> {
    const col = await this.col(tenant);
    const doc = await col.findOne({ id });
    return doc ? this.toDTO(doc) : null;
  }

  async create(
    tenant: TenantDTO,
    input: {
      id?: string;
      name: string;
      description?: string;
      tags?: string[];
      compensationPolicy?: SagaCompensationPolicy;
      draft?: WorkflowGraphInput;
    }
  ): Promise<WorkflowDTO> {
    const col = await this.col(tenant);
    const draft = input.draft ?? defaultDraft();
    const validation = validateWorkflowGraph(draft);
    const now = new Date().toISOString();

    const doc: WorkflowDoc = {
      id: input.id ?? `wf_${crypto.randomBytes(6).toString("hex")}`,
      tenantId: tenant.id,
      name: input.name,
      description: input.description ?? "",
      tags: input.tags ?? [],
      status: "draft",
      draft,
      validationValid: validation.valid,
      validationErrorCount: validation.errors.length,
      latestVersion: 0,
      latestVersionHash: null,
      compensationPolicy:
        input.compensationPolicy ?? SagaCompensationPolicy.BACKWARD_RECOVERY,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    };

    await col.insertOne(doc);
    return this.toDTO(doc);
  }

  async update(
    tenant: TenantDTO,
    id: string,
    patch: {
      name?: string;
      description?: string;
      tags?: string[];
      compensationPolicy?: SagaCompensationPolicy;
      draft?: WorkflowGraphInput;
    }
  ): Promise<WorkflowDTO> {
    const col = await this.col(tenant);
    const updates: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.description !== undefined) updates.description = patch.description;
    if (patch.tags !== undefined) updates.tags = patch.tags;
    if (patch.compensationPolicy !== undefined) {
      updates.compensationPolicy = patch.compensationPolicy;
    }
    if (patch.draft !== undefined) {
      const validation = validateWorkflowGraph(patch.draft);
      updates.draft = patch.draft;
      updates.validationValid = validation.valid;
      updates.validationErrorCount = validation.errors.length;
    }

    const updated = await col.findOneAndUpdate(
      { id },
      { $set: updates },
      { returnDocument: "after" }
    );
    if (!updated) {
      throw new AppError(404, "WORKFLOW_NOT_FOUND", `Workflow "${id}" not found.`);
    }
    return this.toDTO(updated);
  }

  async delete(tenant: TenantDTO, id: string): Promise<boolean> {
    const col = await this.col(tenant);
    const vCol = await this.versionCol(tenant);
    const res = await col.deleteOne({ id });
    if (res.deletedCount > 0) {
      await vCol.deleteMany({ workflowId: id });
      return true;
    }
    return false;
  }

  async publish(
    tenant: TenantDTO,
    id: string,
    actor: string,
    notes: string
  ): Promise<{ workflow: WorkflowDTO; version: WorkflowVersionDTO }> {
    const wf = await this.getById(tenant, id);
    if (!wf) {
      throw new AppError(404, "WORKFLOW_NOT_FOUND", `Workflow "${id}" not found.`);
    }

    const validation = validateWorkflowGraph(wf.draft);
    if (!validation.valid || !validation.executionGraph) {
      throw new AppError(
        422,
        "INVALID_WORKFLOW_GRAPH",
        "Workflow graph failed validation and cannot be published.",
        {
          errors: validation.errors,
          warnings: validation.warnings,
          cycleNodeIds: validation.cycleNodeIds,
          cycleEdgeIds: validation.cycleEdgeIds,
        }
      );
    }

    const vCol = await this.versionCol(tenant);
    const nextVersion = wf.latestVersion + 1;
    const now = new Date().toISOString();

    const startNode = validation.executionGraph.nodes.find((n) => n.type === "start");
    const nodeTriggers = (startNode?.data as { triggers?: WorkflowTriggerDef[] } | undefined)?.triggers;
    const effectiveTriggers = nodeTriggers ?? wf.triggers ?? [];

    const versionDoc: WorkflowVersionDoc = {
      id: `wfv_${crypto.randomBytes(6).toString("hex")}`,
      tenantId: tenant.id,
      workflowId: wf.id,
      versionNumber: nextVersion,
      graphSchemaVersion: GRAPH_SCHEMA_VERSION,
      triggers: effectiveTriggers,
      notes,
      executionGraph: validation.executionGraph,
      hash: validation.executionGraph.hash,
      publishedBy: actor,
      createdAt: now,
    };

    await vCol.insertOne(versionDoc);

    const col = await this.col(tenant);
    const updatedWf = await col.findOneAndUpdate(
      { id: wf.id },
      {
        $set: {
          status: "published",
          graphSchemaVersion: GRAPH_SCHEMA_VERSION,
          triggers: effectiveTriggers,
          validationValid: true,
          validationErrorCount: 0,
          latestVersion: nextVersion,
          latestVersionHash: versionDoc.hash,
          publishedAt: now,
          updatedAt: now,
        },
      },
      { returnDocument: "after" }
    );

    return {
      workflow: this.toDTO(updatedWf!),
      version: this.toVersionDTO(versionDoc),
    };
  }

  async updateTriggers(
    tenant: TenantDTO,
    workflowId: string,
    triggers: WorkflowTriggerDef[]
  ): Promise<WorkflowDTO> {
    const col = await this.col(tenant);
    const updated = await col.findOneAndUpdate(
      { id: workflowId },
      { $set: { triggers, updatedAt: new Date().toISOString() } },
      { returnDocument: "after" }
    );
    if (!updated) {
      throw new AppError(404, "WORKFLOW_NOT_FOUND", `Workflow "${workflowId}" not found.`);
    }
    return this.toDTO(updated);
  }

  async listVersions(
    tenant: TenantDTO,
    workflowId: string
  ): Promise<WorkflowVersionDTO[]> {
    const vCol = await this.versionCol(tenant);
    const docs = await vCol.find(
      { workflowId },
      { sort: { versionNumber: -1 } }
    );
    return docs.map((d) => this.toVersionDTO(d));
  }

  async restoreVersion(
    tenant: TenantDTO,
    workflowId: string,
    versionNumber: number
  ): Promise<WorkflowDTO> {
    const vCol = await this.versionCol(tenant);
    const versionDoc = await vCol.findOne({ workflowId, versionNumber });
    if (!versionDoc) {
      throw new AppError(
        404,
        "VERSION_NOT_FOUND",
        `Version v${versionNumber} not found for workflow "${workflowId}".`
      );
    }

    return this.update(tenant, workflowId, {
      draft: {
        nodes: versionDoc.executionGraph.nodes,
        edges: versionDoc.executionGraph.edges,
      },
    });
  }

  async countStats(tenant: TenantDTO): Promise<{
    totalWorkflows: number;
    validWorkflows: number;
    invalidWorkflows: number;
    publishedWorkflows: number;
    totalVersions: number;
    lastRunState: WorkflowRunStub["state"] | null;
  }> {
    const col = await this.col(tenant);
    const vCol = await this.versionCol(tenant);
    const rCol = await this.runCol(tenant);

    const [totalWorkflows, validWorkflows, publishedWorkflows, totalVersions, lastRuns] =
      await Promise.all([
        col.countDocuments({}),
        col.countDocuments({ validationValid: true }),
        col.countDocuments({ status: "published" }),
        vCol.countDocuments({}),
        rCol.find({}, { sort: { startedAt: -1 }, limit: 1 }),
      ]);

    return {
      totalWorkflows,
      validWorkflows,
      invalidWorkflows: totalWorkflows - validWorkflows,
      publishedWorkflows,
      totalVersions,
      lastRunState: lastRuns[0]?.state ?? null,
    };
  }

  /**
   * Week 2 stub: list persisted workflow run records (empty until Week 2 engine executes).
   */
  async listRunsStub(
    tenant: TenantDTO,
    workflowId: string
  ): Promise<WorkflowRunStub[]> {
    const rCol = await this.runCol(tenant);
    const docs = await rCol.find(
      { workflowId },
      { sort: { startedAt: -1 }, limit: 25 }
    );
    return docs.map(({ _id: _, ...rest }) => rest as WorkflowRunStub);
  }
}
