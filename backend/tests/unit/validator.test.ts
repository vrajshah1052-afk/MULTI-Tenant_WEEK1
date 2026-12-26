import { describe, expect, it } from "vitest";
import {
  validateWorkflowGraph,
  wouldCreateCycle,
  type WorkflowGraphInput,
} from "@flowcraft/shared";

function validLinearGraph(): WorkflowGraphInput {
  return {
    nodes: [
      {
        id: "start",
        type: "start",
        position: { x: 0, y: 0 },
        data: { label: "Start", triggerType: "manual" },
      },
      {
        id: "t1",
        type: "task",
        position: { x: 200, y: 0 },
        data: {
          label: "Call API",
          taskKind: "http",
          timeoutMs: 5000,
          retries: 2,
          retryBackoffMs: 500,
          config: { method: "POST", url: "https://example.com/hook", headers: {} },
        },
      },
      {
        id: "end",
        type: "end",
        position: { x: 400, y: 0 },
        data: { label: "Done", outcome: "success" },
      },
    ],
    edges: [
      { id: "e1", source: "start", target: "t1" },
      { id: "e2", source: "t1", target: "end" },
    ],
  };
}

describe("DAG Workflow Validator", () => {
  it("validates a clean linear DAG and emits deterministic hash", () => {
    const g = validLinearGraph();
    const res1 = validateWorkflowGraph(g);
    expect(res1.valid).toBe(true);
    expect(res1.errors).toHaveLength(0);
    expect(res1.executionGraph).not.toBeNull();
    expect(res1.executionGraph!.topologicalOrder).toEqual(["start", "t1", "end"]);
    expect(res1.executionGraph!.entryNodeId).toBe("start");
    expect(res1.executionGraph!.terminalNodeIds).toEqual(["end"]);

    // Moving visual coordinates must NOT change the ExecutionGraph hash
    const moved: WorkflowGraphInput = {
      ...g,
      nodes: g.nodes.map((n) => ({
        ...n,
        position: { x: n.position.x + 120, y: n.position.y + 80 },
      })),
    };
    const res2 = validateWorkflowGraph(moved);
    expect(res2.executionGraph!.hash).toBe(res1.executionGraph!.hash);
  });

  it("computes parallel layers accurately for fan-out/fan-in DAGs", () => {
    const g: WorkflowGraphInput = {
      nodes: [
        { id: "s", type: "start", position: { x: 0, y: 0 }, data: { label: "S", triggerType: "manual" } },
        { id: "a", type: "task", position: { x: 1, y: 0 }, data: { label: "A", taskKind: "delay", timeoutMs: 1000, retries: 0, retryBackoffMs: 0, config: { durationMs: 500 } } },
        { id: "b", type: "task", position: { x: 1, y: 1 }, data: { label: "B", taskKind: "delay", timeoutMs: 1000, retries: 0, retryBackoffMs: 0, config: { durationMs: 500 } } },
        { id: "e", type: "end", position: { x: 2, y: 0 }, data: { label: "E", outcome: "success" } },
      ],
      edges: [
        { id: "e1", source: "s", target: "a" },
        { id: "e2", source: "s", target: "b" },
        { id: "e3", source: "a", target: "e" },
        { id: "e4", source: "b", target: "e" },
      ],
    };
    const res = validateWorkflowGraph(g);
    expect(res.valid).toBe(true);
    expect(res.executionGraph!.parallelLayers).toEqual([["s"], ["a", "b"], ["e"]]);
  });

  it("detects cycles via DFS + Kahn and reports exact cycle nodes/edges", () => {
    const g: WorkflowGraphInput = {
      nodes: [
        { id: "s", type: "start", position: { x: 0, y: 0 }, data: { label: "Start", triggerType: "manual" } },
        { id: "a", type: "task", position: { x: 1, y: 0 }, data: { label: "A", taskKind: "delay", timeoutMs: 1000, retries: 0, retryBackoffMs: 0, config: { durationMs: 500 } } },
        { id: "b", type: "task", position: { x: 2, y: 0 }, data: { label: "B", taskKind: "delay", timeoutMs: 1000, retries: 0, retryBackoffMs: 0, config: { durationMs: 500 } } },
        { id: "e", type: "end", position: { x: 3, y: 0 }, data: { label: "End", outcome: "success" } },
      ],
      edges: [
        { id: "e1", source: "s", target: "a" },
        { id: "e2", source: "a", target: "b" },
        { id: "e3", source: "b", target: "a" },
        { id: "e4", source: "b", target: "e" },
      ],
    };
    const res = validateWorkflowGraph(g);
    expect(res.valid).toBe(false);
    expect(res.errors.some((i) => i.code === "CYCLE_DETECTED")).toBe(true);
    expect(res.cycleNodeIds.sort()).toEqual(["a", "b"]);
    expect(res.cycleEdgeIds.sort()).toEqual(["e2", "e3"]);
    expect(res.executionGraph).toBeNull();
  });

  it("blocks cycle creation in wouldCreateCycle()", () => {
    const edges = [
      { source: "s", target: "a" },
      { source: "a", target: "b" },
    ];
    expect(wouldCreateCycle(edges, "b", "s")).toBe(true);
    expect(wouldCreateCycle(edges, "b", "a")).toBe(true);
    expect(wouldCreateCycle(edges, "a", "a")).toBe(true);
    expect(wouldCreateCycle(edges, "b", "c")).toBe(false);
  });

  it("rejects missing Start, multiple Starts, missing End, and self-loops", () => {
    const emptyRes = validateWorkflowGraph({ nodes: [], edges: [] });
    expect(emptyRes.errors.map((e) => e.code)).toContain("MISSING_START");
    expect(emptyRes.errors.map((e) => e.code)).toContain("MISSING_END");

    const multi = validLinearGraph();
    multi.nodes.push({
      id: "start2",
      type: "start",
      position: { x: 0, y: 100 },
      data: { label: "Start 2", triggerType: "manual" },
    });
    multi.edges.push({ id: "self", source: "t1", target: "t1" });
    const res = validateWorkflowGraph(multi);
    expect(res.errors.map((e) => e.code)).toContain("MULTIPLE_STARTS");
    expect(res.errors.map((e) => e.code)).toContain("SELF_LOOP");
  });

  it("enforces condition true/false branches and handle rules", () => {
    const g: WorkflowGraphInput = {
      nodes: [
        { id: "s", type: "start", position: { x: 0, y: 0 }, data: { label: "S", triggerType: "manual" } },
        { id: "c", type: "condition", position: { x: 1, y: 0 }, data: { label: "Check", expression: "x > 1" } },
        { id: "e1", type: "end", position: { x: 2, y: 0 }, data: { label: "OK", outcome: "success" } },
        { id: "orphan", type: "task", position: { x: 0, y: 200 }, data: { label: "Orphan", taskKind: "transform", timeoutMs: 1000, retries: 0, retryBackoffMs: 0, config: { language: "jsonata", expression: "" } } },
      ],
      edges: [
        { id: "edge1", source: "s", target: "c" },
        { id: "edge2", source: "c", target: "e1", sourceHandle: "true" },
        { id: "edge3", source: "e1", target: "s" },
      ],
    };
    const res = validateWorkflowGraph(g);
    const codes = new Set(res.errors.map((e) => e.code));
    expect(codes.has("CONDITION_MISSING_FALSE")).toBe(true);
    expect(codes.has("INVALID_START_INCOMING")).toBe(true);
    expect(codes.has("INVALID_END_OUTGOING")).toBe(true);
    expect(codes.has("ORPHAN_NODE")).toBe(true);
    expect(codes.has("INVALID_NODE_CONFIG")).toBe(true);
  });
});
