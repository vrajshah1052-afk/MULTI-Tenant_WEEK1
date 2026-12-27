import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Workflow } from "lucide-react";
import {
  RUN_STATUSES,
  RUN_TRANSITIONS,
  STEP_STATUSES,
  STEP_TRANSITIONS,
  type RunStatus,
  type StepStatus,
} from "@flowcraft/shared";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { StatusChip } from "@/components/runs/StatusChip";
import { cn } from "@/lib/utils";

export function StateExplorerPage() {
  const activeTenant = useAppStore((s) => s.activeTenant);
  const [machine, setMachine] = React.useState<"run" | "step">("run");
  const [selectedState, setSelectedState] = React.useState<string>("RUNNING");
  const [selectedRunId, setSelectedRunId] = React.useState<string>("");

  const { data: runsData } = useQuery({
    queryKey: ["runs-explorer", activeTenant?.id],
    queryFn: () => api.runs.list({ limit: 25 }),
    enabled: Boolean(activeTenant),
  });

  const { data: runDetail } = useQuery({
    queryKey: ["run-detail-explorer", activeTenant?.id, selectedRunId],
    queryFn: () => api.runs.get(selectedRunId),
    enabled: Boolean(activeTenant && selectedRunId),
  });

  const visited = React.useMemo(() => {
    const set = new Set<string>();
    if (!runDetail) return set;
    for (const ev of runDetail.events) {
      if (machine === "run" && ev.entity === "run" && ev.toStatus) set.add(ev.toStatus);
      if (machine === "step" && ev.entity === "step" && ev.toStatus) set.add(ev.toStatus);
    }
    if (machine === "run") set.add(runDetail.run.status);
    return set;
  }, [runDetail, machine]);

  const states = machine === "run" ? RUN_STATUSES : STEP_STATUSES;
  const table: Record<string, readonly string[]> =
    machine === "run"
      ? (RUN_TRANSITIONS as Record<RunStatus, readonly RunStatus[]>)
      : (STEP_TRANSITIONS as Record<StepStatus, readonly StepStatus[]>);
  const allowedNext = table[selectedState] ?? [];

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Workflow className="h-6 w-6 text-primary" /> State Machine Explorer
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Interactive view of the single declarative transition table enforced atomically by <code className="font-mono text-xs">StateMachineEngine</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border bg-card p-0.5 text-xs">
            <button
              onClick={() => {
                setMachine("run");
                setSelectedState("RUNNING");
              }}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium transition-colors",
                machine === "run" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
              )}
            >
              Run Machine
            </button>
            <button
              onClick={() => {
                setMachine("step");
                setSelectedState("RUNNING");
              }}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium transition-colors",
                machine === "step" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
              )}
            >
              Step Machine
            </button>
          </div>
          <Select
            value={selectedRunId}
            onChange={(e) => setSelectedRunId(e.target.value)}
            className="w-60 text-xs"
          >
            <option value="">Overlay a run path (optional)…</option>
            {(runsData?.runs ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.id} ({r.status})
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {states.map((st) => {
          const isSelected = st === selectedState;
          const isTarget = allowedNext.includes(st);
          const wasVisited = visited.has(st);
          const isCurrent = machine === "run" && runDetail?.run.status === st;
          return (
            <button
              key={st}
              onClick={() => setSelectedState(st)}
              className={cn(
                "rounded-xl border p-4 text-left transition-all",
                isSelected
                  ? "border-primary bg-primary/10 ring-2 ring-primary/30"
                  : isTarget
                    ? "border-emerald-500/50 bg-emerald-500/5"
                    : wasVisited
                      ? "border-indigo-500/50 bg-indigo-500/5"
                      : "border-border bg-card hover:border-primary/40"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <StatusChip status={st} />
                {isCurrent && (
                  <span className="rounded bg-primary px-1.5 py-0.5 text-[9px] font-bold text-primary-foreground">
                    CURRENT
                  </span>
                )}
                {!isCurrent && isTarget && (
                  <span className="text-[10px] font-medium text-emerald-400">allowed →</span>
                )}
                {!isCurrent && !isTarget && wasVisited && (
                  <span className="text-[10px] font-medium text-indigo-300">visited</span>
                )}
              </div>
              <div className="mt-3 text-[11px] text-muted-foreground">
                {(table[st] ?? []).length === 0 ? (
                  <span className="italic">Terminal state (no outgoing transitions)</span>
                ) : (
                  <div className="flex flex-wrap items-center gap-1">
                    {(table[st] ?? []).map((nxt) => (
                      <span
                        key={nxt}
                        className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]"
                      >
                        <ArrowRight className="h-2.5 w-2.5" /> {nxt}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>

      <Card className="glass-panel">
        <CardHeader>
          <CardTitle className="text-sm">Illegal Transition Guarantee</CardTitle>
          <CardDescription>
            Every move NOT listed above throws <code className="font-mono">IllegalTransitionError</code> before writing to MongoDB, and every legal move atomically updates <code className="font-mono">version</code> + appends a <code className="font-mono">run_events</code> document inside the same transaction.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          Selected state <strong className="text-foreground">{selectedState}</strong> has{" "}
          <strong className="text-foreground">{allowedNext.length}</strong> legal outgoing transition(s) and{" "}
          <strong className="text-foreground">{states.length - allowedNext.length}</strong> blocked illegal transition(s).
        </CardContent>
      </Card>
    </div>
  );
}
