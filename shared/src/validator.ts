import {
  conditionNodeDataSchema,
  endNodeDataSchema,
  startNodeDataSchema,
  taskNodeDataSchema,
} from "./schemas.js";
import { canonicalStringify, sha256Hex } from "./hash.js";
import type {
  ExecutionGraph,
  FlowEdge,
  FlowNode,
  ValidationIssue,
  ValidationResult,
  WorkflowGraphInput,
} from "./types.js";

function issueId(code: string, key: string): string {
  return `${code}:${key}`;
}

/**
 * Checks whether adding a directed edge `source -> target` would introduce a cycle.
 * Used in React Flow's `isValidConnection` callback for instant loop prevention.
 */
export function wouldCreateCycle(
  edges: Pick<FlowEdge, "source" | "target">[],
  source: string,
  target: string
): boolean {
  if (source === target) return true;
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.source);
    if (list) list.push(e.target);
    else adj.set(e.source, [e.target]);
  }
  // If `source` is reachable from `target`, adding `source -> target` closes a cycle.
  const visited = new Set<string>();
  const stack: string[] = [target];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === source) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const nexts = adj.get(curr);
    if (nexts) {
      for (const n of nexts) {
        if (!visited.has(n)) stack.push(n);
      }
    }
  }
  return false;
}

/**
 * DFS cycle detection returning the exact set of nodes and edges participating in cycles.
 */
function detectCyclesDFS(
  nodes: FlowNode[],
  edges: FlowEdge[]
): { cycleNodeIds: string[]; cycleEdgeIds: string[]; cyclePath: string[] } {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;

  const adj = new Map<string, Array<{ target: string; edgeId: string }>>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (adj.has(e.source) && adj.has(e.target) && e.source !== e.target) {
      adj.get(e.source)!.push({ target: e.target, edgeId: e.id });
    }
  }

  const color = new Map<string, number>();
  for (const n of nodes) color.set(n.id, WHITE);

  const cycleNodes = new Set<string>();
  const cycleEdges = new Set<string>();
  let firstCyclePath: string[] = [];

  const pathNodes: string[] = [];
  const pathEdges: string[] = [];

  function dfs(u: string) {
    color.set(u, GRAY);
    pathNodes.push(u);

    for (const { target: v, edgeId } of adj.get(u) ?? []) {
      const c = color.get(v) ?? WHITE;
      if (c === GRAY) {
        const idx = pathNodes.indexOf(v);
        if (idx !== -1) {
          const nodesInCycle = pathNodes.slice(idx);
          for (const cn of nodesInCycle) cycleNodes.add(cn);
          for (let i = idx; i < pathEdges.length; i++) {
            cycleEdges.add(pathEdges[i]);
          }
          cycleEdges.add(edgeId);
          if (firstCyclePath.length === 0) {
            firstCyclePath = [...nodesInCycle, v];
          }
        }
      } else if (c === WHITE) {
        pathEdges.push(edgeId);
        dfs(v);
        pathEdges.pop();
      }
    }

    pathNodes.pop();
    color.set(u, BLACK);
  }

  for (const n of nodes) {
    if ((color.get(n.id) ?? WHITE) === WHITE) {
      dfs(n.id);
    }
  }

  return {
    cycleNodeIds: Array.from(cycleNodes),
    cycleEdgeIds: Array.from(cycleEdges),
    cyclePath: firstCyclePath,
  };
}

/**
 * Kahn's algorithm for topological ordering and parallel layer extraction.
 */
function runKahn(
  nodeIds: string[],
  validEdges: FlowEdge[]
): { order: string[]; layers: string[][]; hasCycle: boolean } {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const e of validEdges) {
    if (!inDegree.has(e.source) || !inDegree.has(e.target)) continue;
    adj.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  // Deterministic ordering by node ID within each layer
  let frontier = nodeIds
    .filter((id) => (inDegree.get(id) ?? 0) === 0)
    .sort();
  const order: string[] = [];
  const layers: string[][] = [];

  while (frontier.length > 0) {
    layers.push([...frontier]);
    const nextFrontier: string[] = [];
    for (const u of frontier) {
      order.push(u);
      for (const v of adj.get(u) ?? []) {
        const deg = (inDegree.get(v) ?? 1) - 1;
        inDegree.set(v, deg);
        if (deg === 0) nextFrontier.push(v);
      }
    }
    frontier = nextFrontier.sort();
  }

  return {
    order,
    layers,
    hasCycle: order.length !== nodeIds.length,
  };
}

function validateNodeConfig(node: FlowNode): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const schema =
    node.type === "start"
      ? startNodeDataSchema
      : node.type === "task"
        ? taskNodeDataSchema
        : node.type === "condition"
          ? conditionNodeDataSchema
          : endNodeDataSchema;

  const parsed = schema.safeParse(node.data);
  if (!parsed.success) {
    for (const err of parsed.error.issues) {
      const pathStr = err.path.length > 0 ? `${err.path.join(".")}: ` : "";
      issues.push({
        id: issueId("INVALID_NODE_CONFIG", `${node.id}:${err.path.join(".")}`),
        code: "INVALID_NODE_CONFIG",
        severity: "error",
        message: `Node "${String((node.data as { label?: unknown })?.label || node.id)}" — ${pathStr}${err.message}`,
        nodeIds: [node.id],
        edgeIds: [],
      });
    }
  }
  return issues;
}

export function validateWorkflowGraph(input: WorkflowGraphInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  const nodes = input.nodes ?? [];
  const edges = input.edges ?? [];

  // Duplicate node ID check
  const nodeMap = new Map<string, FlowNode>();
  const duplicateNodeIds = new Set<string>();
  for (const n of nodes) {
    if (nodeMap.has(n.id)) {
      duplicateNodeIds.add(n.id);
    } else {
      nodeMap.set(n.id, n);
    }
  }
  for (const dupId of duplicateNodeIds) {
    issues.push({
      id: issueId("DUPLICATE_NODE_ID", dupId),
      code: "DUPLICATE_NODE_ID",
      severity: "error",
      message: `Duplicate node ID "${dupId}" detected.`,
      nodeIds: [dupId],
      edgeIds: [],
    });
  }

  const uniqueNodes = Array.from(nodeMap.values());
  const startNodes = uniqueNodes.filter((n) => n.type === "start");
  const endNodes = uniqueNodes.filter((n) => n.type === "end");

  // 1. Exactly one Start
  if (startNodes.length === 0) {
    issues.push({
      id: issueId("MISSING_START", "graph"),
      code: "MISSING_START",
      severity: "error",
      message: "Workflow must have exactly one Start node.",
      nodeIds: [],
      edgeIds: [],
    });
  } else if (startNodes.length > 1) {
    issues.push({
      id: issueId("MULTIPLE_STARTS", "graph"),
      code: "MULTIPLE_STARTS",
      severity: "error",
      message: `Workflow must have exactly one Start node (found ${startNodes.length}).`,
      nodeIds: startNodes.map((n) => n.id),
      edgeIds: [],
    });
  }

  // 2. At least one End
  if (endNodes.length === 0) {
    issues.push({
      id: issueId("MISSING_END", "graph"),
      code: "MISSING_END",
      severity: "error",
      message: "Workflow must have at least one End node.",
      nodeIds: [],
      edgeIds: [],
    });
  }

  // 3. Edge integrity, self-loops, duplicates
  const seenEdgeSignatures = new Set<string>();
  const validEdges: FlowEdge[] = [];
  const incoming = new Map<string, FlowEdge[]>();
  const outgoing = new Map<string, FlowEdge[]>();
  for (const n of uniqueNodes) {
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
  }

  for (const e of edges) {
    const srcNode = nodeMap.get(e.source);
    const tgtNode = nodeMap.get(e.target);

    if (!srcNode || !tgtNode) {
      issues.push({
        id: issueId("UNKNOWN_EDGE_ENDPOINT", e.id),
        code: "UNKNOWN_EDGE_ENDPOINT",
        severity: "error",
        message: `Edge "${e.id}" connects to a missing node.`,
        nodeIds: [e.source, e.target].filter((id) => nodeMap.has(id)),
        edgeIds: [e.id],
      });
      continue;
    }

    if (e.source === e.target) {
      issues.push({
        id: issueId("SELF_LOOP", e.id),
        code: "SELF_LOOP",
        severity: "error",
        message: `Self-loop is not allowed on node "${srcNode.data.label || srcNode.id}".`,
        nodeIds: [srcNode.id],
        edgeIds: [e.id],
      });
      continue;
    }

    const sig = `${e.source}:${e.sourceHandle ?? ""}->${e.target}:${e.targetHandle ?? ""}`;
    if (seenEdgeSignatures.has(sig)) {
      issues.push({
        id: issueId("DUPLICATE_EDGE", e.id),
        code: "DUPLICATE_EDGE",
        severity: "warning",
        message: `Duplicate connection between "${srcNode.data.label || srcNode.id}" and "${tgtNode.data.label || tgtNode.id}".`,
        nodeIds: [srcNode.id, tgtNode.id],
        edgeIds: [e.id],
      });
      continue;
    }
    seenEdgeSignatures.add(sig);

    validEdges.push(e);
    incoming.get(e.target)!.push(e);
    outgoing.get(e.source)!.push(e);
  }

  // 4. Handle-type rules
  for (const n of startNodes) {
    const inc = incoming.get(n.id) ?? [];
    if (inc.length > 0) {
      issues.push({
        id: issueId("INVALID_START_INCOMING", n.id),
        code: "INVALID_START_INCOMING",
        severity: "error",
        message: `Start node "${n.data.label || n.id}" cannot have incoming edges.`,
        nodeIds: [n.id],
        edgeIds: inc.map((e) => e.id),
      });
    }
  }

  for (const n of endNodes) {
    const out = outgoing.get(n.id) ?? [];
    if (out.length > 0) {
      issues.push({
        id: issueId("INVALID_END_OUTGOING", n.id),
        code: "INVALID_END_OUTGOING",
        severity: "error",
        message: `End node "${n.data.label || n.id}" cannot have outgoing edges.`,
        nodeIds: [n.id],
        edgeIds: out.map((e) => e.id),
      });
    }
  }

  // 5. Condition branch completeness & handle validity
  for (const n of uniqueNodes) {
    if (n.type !== "condition") continue;
    const out = outgoing.get(n.id) ?? [];
    const trueEdges = out.filter((e) => e.sourceHandle === "true");
    const falseEdges = out.filter((e) => e.sourceHandle === "false");
    const otherEdges = out.filter(
      (e) => e.sourceHandle !== "true" && e.sourceHandle !== "false"
    );

    if (otherEdges.length > 0) {
      issues.push({
        id: issueId("CONDITION_INVALID_HANDLE", n.id),
        code: "CONDITION_INVALID_HANDLE",
        severity: "error",
        message: `Condition "${n.data.label || n.id}" has edges not connected to the "true" or "false" handle.`,
        nodeIds: [n.id],
        edgeIds: otherEdges.map((e) => e.id),
      });
    }
    if (trueEdges.length === 0) {
      issues.push({
        id: issueId("CONDITION_MISSING_TRUE", n.id),
        code: "CONDITION_MISSING_TRUE",
        severity: "error",
        message: `Condition "${n.data.label || n.id}" is missing a "true" branch.`,
        nodeIds: [n.id],
        edgeIds: [],
      });
    } else if (trueEdges.length > 1) {
      issues.push({
        id: issueId("CONDITION_DUPLICATE_BRANCH", `${n.id}:true`),
        code: "CONDITION_DUPLICATE_BRANCH",
        severity: "error",
        message: `Condition "${n.data.label || n.id}" has multiple "true" branches.`,
        nodeIds: [n.id],
        edgeIds: trueEdges.map((e) => e.id),
      });
    }
    if (falseEdges.length === 0) {
      issues.push({
        id: issueId("CONDITION_MISSING_FALSE", n.id),
        code: "CONDITION_MISSING_FALSE",
        severity: "error",
        message: `Condition "${n.data.label || n.id}" is missing a "false" branch.`,
        nodeIds: [n.id],
        edgeIds: [],
      });
    } else if (falseEdges.length > 1) {
      issues.push({
        id: issueId("CONDITION_DUPLICATE_BRANCH", `${n.id}:false`),
        code: "CONDITION_DUPLICATE_BRANCH",
        severity: "error",
        message: `Condition "${n.data.label || n.id}" has multiple "false" branches.`,
        nodeIds: [n.id],
        edgeIds: falseEdges.map((e) => e.id),
      });
    }
  }

  // 6. Cycle detection (DFS for exact cycle path + Kahn for topological verification)
  const dfsCycle = detectCyclesDFS(uniqueNodes, validEdges);
  const kahn = runKahn(
    uniqueNodes.map((n) => n.id),
    validEdges
  );

  if (dfsCycle.cycleNodeIds.length > 0 || kahn.hasCycle) {
    const labelPath = dfsCycle.cyclePath
      .map((id) => nodeMap.get(id)?.data.label || id)
      .join(" → ");
    issues.push({
      id: issueId("CYCLE_DETECTED", dfsCycle.cycleNodeIds.join(",")),
      code: "CYCLE_DETECTED",
      severity: "error",
      message: labelPath
        ? `Cycle detected: ${labelPath}`
        : "Cycle detected in workflow graph (Kahn topological check failed).",
      nodeIds: dfsCycle.cycleNodeIds,
      edgeIds: dfsCycle.cycleEdgeIds,
    });
  }

  // 7. Orphans & Reachability from Start
  const reachable = new Set<string>();
  if (startNodes.length > 0) {
    const queue = [startNodes[0].id];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (reachable.has(curr)) continue;
      reachable.add(curr);
      for (const e of outgoing.get(curr) ?? []) {
        if (!reachable.has(e.target)) queue.push(e.target);
      }
    }
  }

  for (const n of uniqueNodes) {
    const inc = incoming.get(n.id) ?? [];
    const out = outgoing.get(n.id) ?? [];
    const isIsolated = inc.length === 0 && out.length === 0;

    if (isIsolated && uniqueNodes.length > 1) {
      issues.push({
        id: issueId("ORPHAN_NODE", n.id),
        code: "ORPHAN_NODE",
        severity: "error",
        message: `Node "${n.data.label || n.id}" is disconnected (orphan).`,
        nodeIds: [n.id],
        edgeIds: [],
      });
      continue;
    }

    if (startNodes.length === 1 && n.id !== startNodes[0].id && !reachable.has(n.id)) {
      issues.push({
        id: issueId("UNREACHABLE_NODE", n.id),
        code: "UNREACHABLE_NODE",
        severity: "error",
        message: `Node "${n.data.label || n.id}" is unreachable from Start.`,
        nodeIds: [n.id],
        edgeIds: [],
      });
    }

    if (
      n.type !== "end" &&
      out.length === 0 &&
      (startNodes.length === 1 ? reachable.has(n.id) : true) &&
      !isIsolated
    ) {
      issues.push({
        id: issueId("DEAD_END_NODE", n.id),
        code: "DEAD_END_NODE",
        severity: "error",
        message: `Node "${n.data.label || n.id}" has no outgoing path to an End node.`,
        nodeIds: [n.id],
        edgeIds: [],
      });
    }
  }

  // 8. Per-node config completeness via Zod
  for (const n of uniqueNodes) {
    issues.push(...validateNodeConfig(n));
  }

  // 9. Week 2 Saga Advisory: warn on side-effecting HTTP tasks with no compensation action
  for (const n of uniqueNodes) {
    if (n.type !== "task") continue;
    const d = n.data as {
      label?: string;
      taskKind?: string;
      sideEffect?: boolean;
      compensateAction?: string;
      compensation?: unknown;
      config?: { method?: string };
    };
    const isMutatingHttp =
      d.taskKind === "http" &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(
        String(d.config?.method ?? "POST").toUpperCase()
      );
    const hasCompensation = Boolean(d.compensation) || Boolean(d.compensateAction?.trim());
    if ((d.sideEffect || isMutatingHttp) && !hasCompensation) {
      issues.push({
        id: issueId("UNCOMPENSATED_SIDE_EFFECT", n.id),
        code: "UNCOMPENSATED_SIDE_EFFECT",
        severity: "warning",
        message: `Task "${d.label || n.id}" performs a side effect without a compensation rollback action.`,
        nodeIds: [n.id],
        edgeIds: [],
      });
    }
  }

  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const valid = errors.length === 0;

  let executionGraph: ExecutionGraph | null = null;
  if (valid && startNodes.length === 1) {
    const adjacency: ExecutionGraph["adjacency"] = {};
    for (const n of uniqueNodes.slice().sort((a, b) => a.id.localeCompare(b.id))) {
      adjacency[n.id] = (outgoing.get(n.id) ?? [])
        .map((e) => ({
          target: e.target,
          edgeId: e.id,
          ...(e.sourceHandle ? { branch: e.sourceHandle } : {}),
        }))
        .sort((a, b) => a.target.localeCompare(b.target));
    }

    const sortedNodes = uniqueNodes
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));
    const sortedEdges = validEdges
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));
    const entryNodeId = startNodes[0].id;
    const terminalNodeIds = endNodes.map((n) => n.id).sort();

    // Hash only execution-relevant structure (exclude visual x/y positions so moving nodes doesn't invalidate hash)
    const hashPayload = {
      nodes: sortedNodes.map((n) => ({ id: n.id, type: n.type, data: n.data })),
      edges: sortedEdges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
      })),
      adjacency,
      topologicalOrder: kahn.order,
      parallelLayers: kahn.layers,
      entryNodeId,
      terminalNodeIds,
    };
    const hash = sha256Hex(canonicalStringify(hashPayload));

    executionGraph = {
      nodes: sortedNodes,
      edges: sortedEdges,
      adjacency,
      topologicalOrder: kahn.order,
      parallelLayers: kahn.layers,
      entryNodeId,
      terminalNodeIds,
      hash,
    };
  }

  return {
    valid,
    errors,
    warnings,
    issues,
    cycleNodeIds: dfsCycle.cycleNodeIds,
    cycleEdgeIds: dfsCycle.cycleEdgeIds,
    executionGraph,
    stats: {
      nodeCount: uniqueNodes.length,
      edgeCount: validEdges.length,
      startCount: startNodes.length,
      endCount: endNodes.length,
      maxDepth: kahn.layers.length,
    },
  };
}
