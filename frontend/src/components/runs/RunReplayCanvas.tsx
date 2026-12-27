import * as React from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  getSmoothStepPath,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { ExecutionGraph, StepRunDTO } from "@flowcraft/shared";
import { StatusChip } from "./StatusChip";
import { cn } from "@/lib/utils";

const STATUS_BORDER: Record<string, string> = {
  PENDING: "border-border",
  SCHEDULED: "border-sky-500/50",
  RUNNING: "border-blue-500 ring-2 ring-blue-500/30 shadow-[0_0_16px_rgba(59,130,246,0.35)]",
  SUCCEEDED: "border-emerald-500/70 bg-emerald-500/5",
  FAILED: "border-red-500 ring-2 ring-red-500/30 shadow-[0_0_16px_rgba(239,68,68,0.4)]",
  RETRYING: "border-amber-500 ring-2 ring-amber-500/25",
  SKIPPED: "border-dashed border-muted-foreground/40 opacity-55",
  COMPENSATING: "border-purple-400 ring-2 ring-purple-500/40 shadow-[0_0_18px_rgba(168,85,247,0.45)]",
  COMPENSATED: "border-purple-500/70 bg-purple-500/10",
  COMPENSATION_FAILED: "border-rose-500 ring-2 ring-rose-500/40 shadow-[0_0_18px_rgba(244,63,94,0.5)]",
};

function ReplayNode({ data }: NodeProps) {
  const d = data as {
    label: string;
    nodeType: string;
    status: string;
    attempt: number;
    maxAttempts: number;
    compStatus: string;
    selectedStep: boolean;
  };
  return (
    <div
      className={cn(
        "relative min-w-[175px] rounded-xl border bg-card/95 px-3 py-2 shadow-md transition-all duration-200",
        STATUS_BORDER[d.status] ?? "border-border",
        d.selectedStep && "ring-2 ring-primary"
      )}
    >
      {d.nodeType !== "start" && (
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !opacity-40" />
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
          {d.nodeType}
        </span>
        {d.attempt > 0 && (
          <span className="font-mono text-[9px] text-muted-foreground">
            #{d.attempt}/{d.maxAttempts}
          </span>
        )}
      </div>
      <div className="mt-0.5 truncate text-xs font-semibold">{d.label}</div>
      <div className="mt-1.5">
        <StatusChip status={d.status} className="px-1.5 py-0 text-[9px]" />
      </div>
      {d.nodeType !== "end" && (
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !opacity-40" />
      )}
    </div>
  );
}

function ReplayEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps) {
  const [edgePath] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    borderRadius: 12,
  });
  const reverse = Boolean((data as { reverse?: boolean })?.reverse);
  const active = Boolean((data as { active?: boolean })?.active);

  return (
    <BaseEdge
      id={id}
      path={edgePath}
      className={reverse || active ? "edge-flow-animated" : undefined}
      style={{
        stroke: reverse
          ? "#a855f7"
          : active
            ? "#10b981"
            : "hsl(var(--muted-foreground) / 0.45)",
        strokeWidth: reverse ? 3 : active ? 2.5 : 1.75,
        animationDirection: reverse ? "reverse" : "normal",
      }}
    />
  );
}

const REPLAY_NODE_TYPES = { replay: ReplayNode };
const REPLAY_EDGE_TYPES = { replay: ReplayEdge };

function ReplayCanvasInner({
  graph,
  steps,
  selectedNodeId,
  onSelectNode,
  compact = false,
}: {
  graph: ExecutionGraph | null;
  steps: StepRunDTO[];
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string) => void;
  compact?: boolean;
}) {
  const stepMap = React.useMemo(
    () => new Map(steps.map((s) => [s.nodeId, s])),
    [steps]
  );

  const nodes: Node[] = React.useMemo(() => {
    if (!graph) return [];
    return graph.nodes.map((n, idx) => {
      const s = stepMap.get(n.id);
      return {
        id: n.id,
        type: "replay",
        position: compact
          ? { x: idx * 210, y: 60 }
          : n.position,
        data: {
          label: (n.data as { label?: string }).label || n.id,
          nodeType: n.type,
          status: s?.status ?? "PENDING",
          attempt: s?.attempt ?? 0,
          maxAttempts: s?.maxAttempts ?? 1,
          compStatus: s?.compensation.status ?? "NONE",
          selectedStep: selectedNodeId === n.id,
        },
        draggable: false,
      };
    });
  }, [graph, stepMap, selectedNodeId, compact]);

  const edges: Edge[] = React.useMemo(() => {
    if (!graph) return [];
    return graph.edges.map((e) => {
      const src = stepMap.get(e.source);
      const tgt = stepMap.get(e.target);
      const isReverse =
        src?.status === "COMPENSATING" ||
        src?.status === "COMPENSATED" ||
        tgt?.status === "COMPENSATING" ||
        tgt?.status === "COMPENSATED" ||
        src?.status === "COMPENSATION_FAILED" ||
        tgt?.status === "COMPENSATION_FAILED";
      const isActive =
        src?.status === "SUCCEEDED" &&
        (tgt?.status === "SUCCEEDED" || tgt?.status === "RUNNING" || tgt?.status === "RETRYING");
      return {
        id: e.id,
        type: "replay",
        source: e.source,
        target: e.target,
        data: { reverse: isReverse, active: isActive },
      };
    });
  }, [graph, stepMap]);

  if (!graph) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Execution graph unavailable.
      </div>
    );
  }

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={REPLAY_NODE_TYPES}
      edgeTypes={REPLAY_EDGE_TYPES}
      onNodeClick={(_e, node) => onSelectNode?.(node.id)}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      fitView
      fitViewOptions={{ padding: 0.22 }}
      proOptions={{ hideAttribution: true }}
    >
      <Background
        variant={BackgroundVariant.Dots}
        gap={18}
        size={1}
        color="hsl(var(--muted-foreground) / 0.2)"
      />
    </ReactFlow>
  );
}

export function RunReplayCanvas(props: {
  graph: ExecutionGraph | null;
  steps: StepRunDTO[];
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string) => void;
  compact?: boolean;
}) {
  return (
    <ReactFlowProvider>
      <ReplayCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
