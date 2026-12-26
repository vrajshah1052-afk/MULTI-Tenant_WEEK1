import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from "@xyflow/react";

export function FlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  sourceHandleId,
  label,
  data,
  selected,
}: EdgeProps) {
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    borderRadius: 16,
  });

  const isCycle = Boolean((data as { isCycle?: boolean } | undefined)?.isCycle);
  const stroke = isCycle
    ? "hsl(var(--destructive))"
    : sourceHandleId === "true"
      ? "#10b981"
      : sourceHandleId === "false"
        ? "#ef4444"
        : selected
          ? "hsl(var(--primary))"
          : "hsl(var(--muted-foreground) / 0.7)";

  const displayLabel =
    label ??
    (sourceHandleId === "true"
      ? "true"
      : sourceHandleId === "false"
        ? "false"
        : "");

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        className={isCycle ? "edge-flow-animated" : "edge-flow-animated"}
        style={{
          stroke,
          strokeWidth: isCycle ? 3 : selected ? 2.5 : 2,
          filter: isCycle ? "drop-shadow(0 0 6px rgba(239,68,68,0.85))" : undefined,
        }}
      />
      {displayLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            }}
            className="nodrag nopan pointer-events-none absolute rounded-full border border-border bg-card/95 px-2 py-0.5 font-mono text-[10px] font-medium shadow-sm"
          >
            {displayLabel}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
