import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  AlertCircle,
  Bell,
  Clock,
  Code2,
  Flag,
  GitBranch,
  Globe,
  Play,
} from "lucide-react";
import type {
  ConditionNodeData,
  EndNodeData,
  StartNodeData,
  TaskNodeData,
} from "@flowcraft/shared";
import { cn } from "@/lib/utils";

type VisualMeta = {
  invalid?: boolean;
  inCycle?: boolean;
  errorCount?: number;
};

function NodeShell({
  selected,
  invalid,
  inCycle,
  errorCount,
  stripeClass,
  icon,
  typeLabel,
  label,
  subtitle,
  children,
}: {
  selected?: boolean;
  invalid?: boolean;
  inCycle?: boolean;
  errorCount?: number;
  stripeClass: string;
  icon: React.ReactNode;
  typeLabel: string;
  label: string;
  subtitle: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative min-w-[205px] max-w-[240px] rounded-xl border bg-card/95 px-3.5 py-2.5 shadow-lg backdrop-blur-sm transition-all duration-150",
        selected
          ? "border-primary ring-2 ring-primary/35"
          : "border-border hover:border-primary/50",
        (invalid || inCycle) && "invalid-glow border-destructive"
      )}
    >
      <div
        className={cn("absolute left-0 top-2.5 bottom-2.5 w-1 rounded-r-full", stripeClass)}
      />
      {(invalid || inCycle) && (
        <div
          className="absolute -right-2 -top-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground shadow"
          title={inCycle ? "Part of a cycle" : `${errorCount ?? 1} validation issue(s)`}
        >
          {inCycle ? "↻" : errorCount && errorCount > 1 ? errorCount : <AlertCircle className="h-3 w-3" />}
        </div>
      )}
      <div className="flex items-start gap-2.5 pl-1">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted/80">
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
            {typeLabel}
          </div>
          <div className="truncate text-xs font-semibold text-foreground">
            {label}
          </div>
          <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
            {subtitle}
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}

export function StartNode({ data, selected }: NodeProps) {
  const d = data as unknown as StartNodeData & VisualMeta;
  return (
    <>
      <NodeShell
        selected={selected}
        invalid={d.invalid}
        inCycle={d.inCycle}
        errorCount={d.errorCount}
        stripeClass="bg-emerald-500"
        icon={<Play className="h-3.5 w-3.5 text-emerald-500" />}
        typeLabel="Start"
        label={d.label || "Start"}
        subtitle={
          d.triggerType === "schedule"
            ? d.scheduleCron || "schedule"
            : d.triggerType === "webhook"
              ? d.webhookPath || "webhook"
              : "manual trigger"
        }
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-background !bg-emerald-500"
      />
    </>
  );
}

export function TaskNode({ data, selected }: NodeProps) {
  const d = data as unknown as TaskNodeData & VisualMeta;
  const Icon =
    d.taskKind === "transform"
      ? Code2
      : d.taskKind === "delay"
        ? Clock
        : d.taskKind === "notify"
          ? Bell
          : Globe;

  const sub =
    d.taskKind === "http"
      ? `${(d.config as { method?: string })?.method ?? "POST"} ${(d.config as { url?: string })?.url ?? ""}`
      : d.taskKind === "transform"
        ? `${(d.config as { language?: string })?.language ?? "jsonata"}`
        : d.taskKind === "delay"
          ? `${(d.config as { durationMs?: number })?.durationMs ?? 0}ms`
          : `${(d.config as { channel?: string })?.channel ?? "notify"} → ${(d.config as { recipient?: string })?.recipient ?? ""}`;

  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-background !bg-blue-500"
      />
      <NodeShell
        selected={selected}
        invalid={d.invalid}
        inCycle={d.inCycle}
        errorCount={d.errorCount}
        stripeClass="bg-blue-500"
        icon={<Icon className="h-3.5 w-3.5 text-blue-500" />}
        typeLabel={`Task · ${d.taskKind}`}
        label={d.label || "Task"}
        subtitle={sub}
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-background !bg-blue-500"
      />
    </>
  );
}

export function ConditionNode({ data, selected }: NodeProps) {
  const d = data as unknown as ConditionNodeData & VisualMeta;
  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-background !bg-amber-500"
      />
      <NodeShell
        selected={selected}
        invalid={d.invalid}
        inCycle={d.inCycle}
        errorCount={d.errorCount}
        stripeClass="bg-amber-500"
        icon={<GitBranch className="h-3.5 w-3.5 text-amber-500" />}
        typeLabel="Condition"
        label={d.label || "Condition"}
        subtitle={d.expression || "expression required"}
      >
        <div className="mt-2 flex items-center justify-end gap-3 border-t border-border/60 pt-1.5 text-[10px] font-medium">
          <span className="text-emerald-500">● {d.trueLabel || "true"}</span>
          <span className="text-red-500">● {d.falseLabel || "false"}</span>
        </div>
      </NodeShell>
      <Handle
        id="true"
        type="source"
        position={Position.Right}
        style={{ top: "34%" }}
        className="!h-3 !w-3 !border-2 !border-background !bg-emerald-500"
      />
      <Handle
        id="false"
        type="source"
        position={Position.Right}
        style={{ top: "70%" }}
        className="!h-3 !w-3 !border-2 !border-background !bg-red-500"
      />
    </>
  );
}

export function EndNode({ data, selected }: NodeProps) {
  const d = data as unknown as EndNodeData & VisualMeta;
  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-background !bg-red-500"
      />
      <NodeShell
        selected={selected}
        invalid={d.invalid}
        inCycle={d.inCycle}
        errorCount={d.errorCount}
        stripeClass="bg-red-500"
        icon={<Flag className="h-3.5 w-3.5 text-red-500" />}
        typeLabel="End"
        label={d.label || "End"}
        subtitle={`outcome: ${d.outcome || "success"}`}
      />
    </>
  );
}
