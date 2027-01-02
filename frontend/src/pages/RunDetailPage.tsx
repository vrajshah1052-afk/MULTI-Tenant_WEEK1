import * as React from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Copy,
  Radio,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import type { RunEventDTO, StepRunDTO } from "@flowcraft/shared";
import { api } from "@/lib/api";
import { mergeRunEvents } from "@/lib/wsTrace";
import { useRunTraceStream } from "@/hooks/useRunTraceStream";
import { useAppStore } from "@/stores/appStore";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, Skeleton } from "@/components/ui/card";
import { StatusChip } from "@/components/runs/StatusChip";
import { RunReplayCanvas } from "@/components/runs/RunReplayCanvas";
import { cn, formatRelativeTime } from "@/lib/utils";

export function RunDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const activeTenant = useAppStore((s) => s.activeTenant);
  const activeApiKey = useAppStore((s) => s.activeApiKey);
  const pushToast = useAppStore((s) => s.pushToast);

  const [selectedNodeId, setSelectedNodeId] = React.useState<string | null>(null);
  const [liveEvents, setLiveEvents] = React.useState<RunEventDTO[]>([]);
  const logEndRef = React.useRef<HTMLDivElement>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["run-detail", activeTenant?.id, id],
    queryFn: () => api.runs.get(id),
    enabled: Boolean(activeTenant && id),
    refetchInterval: (query) => {
      const st = query.state.data?.run.status;
      if (st && ["COMPLETED", "FAILED", "COMPENSATED", "COMPENSATION_FAILED", "CANCELLED"].includes(st)) {
        return false;
      }
      return 2000;
    },
  });

  React.useEffect(() => {
    if (!id || !activeTenant) return;
    if (data?.events) {
      setLiveEvents((prev) => mergeRunEvents(prev, data.events));
    }
  }, [id, activeTenant, data?.events]);

  const handleTraceEvent = React.useCallback(
    (ev: RunEventDTO) => {
      setLiveEvents((prev) => mergeRunEvents(prev, ev));
      void refetch();
    },
    [refetch]
  );

  const maxLoadedSeq = React.useMemo(
    () => liveEvents.reduce((max, e) => (e.seq > max ? e.seq : max), 0),
    [liveEvents]
  );

  const { mode: traceMode, reconnect: reconnectTrace } = useRunTraceStream({
    runId: id,
    tenantId: activeTenant?.id ?? null,
    apiKey: activeApiKey || null,
    afterSeq: maxLoadedSeq,
    onEvent: handleTraceEvent,
  });

  React.useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [liveEvents.length]);

  const cancelMutation = useMutation({
    mutationFn: () => api.runs.cancel(id, "Cancelled from Run Detail UI", true),
    onSuccess: () => {
      void refetch();
      pushToast({ title: "Cancellation requested", variant: "warning" });
    },
  });

  const rerunMutation = useMutation({
    mutationFn: () =>
      api.runs.create({
        workflowId: data!.run.workflowId,
        versionNumber: data!.run.versionNumber,
        input: data!.run.input,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["runs"] });
      pushToast({ title: "New run started", description: res.run.id, variant: "success" });
      navigate(`/runs/${res.run.id}`);
    },
  });

  if (isLoading || !data) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-[420px] w-full" />
      </div>
    );
  }

  const { run, steps, executionGraph } = data;
  const isTerminal = ["COMPLETED", "FAILED", "COMPENSATED", "COMPENSATION_FAILED", "CANCELLED"].includes(run.status);
  const selectedStep: StepRunDTO | null =
    steps.find((s) => s.nodeId === selectedNodeId) ?? steps[0] ?? null;

  // Gantt timeline bounds
  const startTimes = steps.filter((s) => s.startedAt).map((s) => new Date(s.startedAt!).getTime());
  const endTimes = steps.filter((s) => s.endedAt).map((s) => new Date(s.endedAt!).getTime());
  const minTs = startTimes.length ? Math.min(...startTimes) : Date.now();
  const maxTs = Math.max(minTs + 100, endTimes.length ? Math.max(...endTimes) : Date.now());
  const totalSpan = Math.max(100, maxTs - minTs);

  const copyJson = (obj: unknown, label: string) => {
    navigator.clipboard.writeText(JSON.stringify(obj, null, 2));
    pushToast({ title: `${label} copied`, variant: "success" });
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-6">
      {run.requiresManualIntervention && (
        <div className="sticky top-14 z-20 flex items-center gap-3 rounded-xl border border-rose-500/50 bg-rose-500/15 p-3.5 text-xs text-rose-200 backdrop-blur-md">
          <AlertTriangle className="h-5 w-5 shrink-0 text-rose-400" />
          <div className="flex-1">
            <div className="font-semibold">Manual Intervention Required</div>
            <div className="mt-0.5 opacity-90">
              {run.error ?? "Saga compensation exhausted retries. Entry logged to dead_letter_queue (Week 3 DLQ UI)."}
            </div>
          </div>
          <Badge variant="destructive">COMPENSATION_FAILED</Badge>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon-sm" onClick={() => navigate("/runs")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight">{run.workflowName}</h1>
              <StatusChip status={run.status} />
              <Badge variant="outline" className="font-mono text-[10px]">
                v{run.versionNumber} · {run.graphHash.slice(0, 8)}
              </Badge>
              <Badge
                variant={
                  traceMode === "ws-connected"
                    ? "success"
                    : traceMode === "reconnecting"
                      ? "warning"
                      : traceMode === "sse-fallback"
                        ? "info"
                        : "outline"
                }
                className="gap-1 font-mono text-[10px]"
              >
                <Radio className={cn("h-3 w-3", traceMode === "ws-connected" && "motion-safe:animate-pulse")} />
                {traceMode === "ws-connected"
                  ? "WS Live"
                  : traceMode === "reconnecting"
                    ? "Reconnecting…"
                    : traceMode === "sse-fallback"
                      ? "SSE Fallback"
                      : "Offline"}
              </Badge>
              {traceMode !== "ws-connected" && (
                <button
                  type="button"
                  onClick={reconnectTrace}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  title="Reconnect WebSocket trace stream"
                >
                  <RefreshCw className="h-2.5 w-2.5" />
                  Retry WS
                </button>
              )}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
              {run.id} · trigger: {run.trigger.type} · created {formatRelativeTime(run.createdAt)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!isTerminal && (
            <Button
              variant="destructive"
              size="sm"
              disabled={cancelMutation.isPending}
              onClick={() => cancelMutation.mutate()}
            >
              <Ban className="h-3.5 w-3.5" />
              Cancel
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={rerunMutation.isPending}
            onClick={() => rerunMutation.mutate()}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Run again with same input
          </Button>
        </div>
      </div>

      {/* Hero DAG + Step Inspector */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <CardHeader className="flex-row items-center justify-between border-b border-border py-3">
            <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
              Execution Replay DAG (Purple reverse arrows = Saga compensation)
            </CardTitle>
            <span className="font-mono text-[10px] text-muted-foreground">
              {steps.length} steps
            </span>
          </CardHeader>
          <div className="h-[360px]">
            <RunReplayCanvas
              graph={executionGraph}
              steps={steps}
              selectedNodeId={selectedStep?.nodeId}
              onSelectNode={(nid) => setSelectedNodeId(nid)}
            />
          </div>
        </Card>

        <Card className="flex flex-col">
          <CardHeader className="border-b border-border py-3">
            <CardTitle className="flex items-center justify-between text-xs uppercase tracking-wider text-muted-foreground">
              <span>Step Inspector</span>
              {selectedStep && <StatusChip status={selectedStep.status} />}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
            {!selectedStep ? (
              <p className="text-muted-foreground">Click any node in the DAG to inspect details.</p>
            ) : (
              <>
                <div>
                  <div className="text-sm font-semibold">{selectedStep.label}</div>
                  <div className="font-mono text-[10px] text-muted-foreground">
                    {selectedStep.nodeId} · attempts {selectedStep.attempt}/{selectedStep.maxAttempts}
                  </div>
                </div>

                {selectedStep.error && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-[11px] text-destructive">
                    {selectedStep.error}
                  </div>
                )}

                {selectedStep.compensation.status !== "NONE" && (
                  <div className="rounded-lg border border-purple-500/30 bg-purple-500/10 p-2.5 text-[11px]">
                    <div className="flex items-center justify-between font-medium text-purple-300">
                      <span>Saga Compensation</span>
                      <span>{selectedStep.compensation.status}</span>
                    </div>
                    <div className="mt-1 text-muted-foreground">
                      Attempts: {selectedStep.compensation.attempts}
                    </div>
                    {selectedStep.compensation.error && (
                      <div className="mt-1 text-rose-400">
                        {selectedStep.compensation.error}
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span>Input</span>
                    <button
                      onClick={() => copyJson(selectedStep.input, "Input")}
                      className="flex items-center gap-1 hover:text-foreground"
                    >
                      <Copy className="h-3 w-3" /> Copy
                    </button>
                  </div>
                  <pre className="max-h-28 overflow-auto rounded-lg border border-border bg-background p-2 font-mono text-[10px]">
                    {JSON.stringify(selectedStep.input, null, 2)}
                  </pre>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span>Output</span>
                    <button
                      onClick={() => copyJson(selectedStep.output, "Output")}
                      className="flex items-center gap-1 hover:text-foreground"
                    >
                      <Copy className="h-3 w-3" /> Copy
                    </button>
                  </div>
                  <pre className="max-h-32 overflow-auto rounded-lg border border-border bg-background p-2 font-mono text-[10px]">
                    {JSON.stringify(selectedStep.output, null, 2)}
                  </pre>
                </div>

                {selectedStep.redactedHeaders && (
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-muted-foreground">
                      Outbound Headers (redacted)
                    </div>
                    <pre className="max-h-24 overflow-auto rounded-lg border border-border bg-background p-2 font-mono text-[10px]">
                      {JSON.stringify(selectedStep.redactedHeaders, null, 2)}
                    </pre>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Gantt Timeline & Event Log */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="border-b border-border py-3">
            <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
              Gantt Step Timeline ({totalSpan}ms span)
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 p-4">
            {steps.map((s) => {
              const sStart = s.startedAt ? new Date(s.startedAt).getTime() : minTs;
              const sEnd = s.endedAt ? new Date(s.endedAt).getTime() : sStart + 30;
              const leftPct = Math.max(0, ((sStart - minTs) / totalSpan) * 100);
              const widthPct = Math.max(4, Math.min(100 - leftPct, ((sEnd - sStart) / totalSpan) * 100));
              const barColor =
                s.status === "SUCCEEDED"
                  ? "bg-emerald-500"
                  : s.status === "FAILED" || s.status === "COMPENSATION_FAILED"
                    ? "bg-red-500"
                    : s.status === "COMPENSATED" || s.status === "COMPENSATING"
                      ? "bg-purple-500"
                      : s.status === "RETRYING"
                        ? "bg-amber-500"
                        : "bg-blue-500";
              return (
                <button
                  key={s.nodeId}
                  onClick={() => setSelectedNodeId(s.nodeId)}
                  className={cn(
                    "grid w-full grid-cols-[140px_1fr_52px] items-center gap-3 rounded-lg px-2 py-1 text-left text-xs hover:bg-accent/50",
                    selectedStep?.nodeId === s.nodeId && "bg-accent/70"
                  )}
                >
                  <span className="truncate font-medium">{s.label}</span>
                  <div className="relative h-4 rounded bg-muted/60">
                    <div
                      className={cn("absolute top-0.5 bottom-0.5 rounded", barColor)}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    />
                  </div>
                  <span className="text-right font-mono text-[10px] text-muted-foreground">
                    ×{s.attempt}
                  </span>
                </button>
              );
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b border-border py-3">
            <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
              Append-Only Event Log ({liveEvents.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="max-h-64 space-y-1.5 overflow-y-auto p-4 font-mono text-[11px]">
            {liveEvents.map((ev) => (
              <div
                key={ev.id}
                className="flex items-start gap-2 rounded-lg border border-border/60 bg-background/50 px-2.5 py-1.5"
              >
                <span className="shrink-0 text-muted-foreground">#{ev.seq}</span>
                <span className="min-w-0 flex-1 text-foreground">{ev.message}</span>
                {ev.toStatus && (
                  <Badge variant="outline" className="shrink-0 text-[9px]">
                    {ev.toStatus}
                  </Badge>
                )}
              </div>
            ))}
            <div ref={logEndRef} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
