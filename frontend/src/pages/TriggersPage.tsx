import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, Radio, Send, Zap } from "lucide-react";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/input";
import { formatRelativeTime } from "@/lib/utils";

const STAGES = [
  "Event Ingested",
  "Change Stream",
  "Run Created",
  "Worker Claimed",
  "Running",
];

export function TriggersPage() {
  const queryClient = useQueryClient();
  const activeTenant = useAppStore((s) => s.activeTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const [eventType, setEventType] = React.useState("order.placed");
  const [dedupeKey, setDedupeKey] = React.useState(() => `evt-${Date.now()}`);
  const [payloadText, setPayloadText] = React.useState(
    JSON.stringify(
      { orderId: "ORD-9001", sku: "SKU-STREAM", amount: 320.5, customerEmail: "stream@example.com" },
      null,
      2
    )
  );
  const [activeStage, setActiveStage] = React.useState(-1);
  const [lastMode, setLastMode] = React.useState<string>("");

  const { data: events = [] } = useQuery({
    queryKey: ["trigger-events", activeTenant?.id],
    queryFn: () => api.events.list(20),
    enabled: Boolean(activeTenant),
    refetchInterval: 4000,
  });

  const { data: metrics } = useQuery({
    queryKey: ["metrics"],
    queryFn: api.metrics.get,
    refetchInterval: 4000,
  });

  const fireMutation = useMutation({
    mutationFn: () => {
      const payload = JSON.parse(payloadText) as Record<string, unknown>;
      return api.events.ingest({
        type: eventType.trim(),
        payload,
        source: "triggers-simulator",
        dedupeKey: dedupeKey.trim() || `evt-${Date.now()}`,
      });
    },
    onSuccess: (res) => {
      setLastMode(res.changeStreamMode);
      setDedupeKey(`evt-${Date.now()}`);
      void queryClient.invalidateQueries({ queryKey: ["trigger-events"] });
      void queryClient.invalidateQueries({ queryKey: ["runs"] });
      setActiveStage(0);
      [1, 2, 3, 4].forEach((stage, i) => {
        setTimeout(() => setActiveStage(stage), (i + 1) * 260);
      });
      pushToast({
        title: res.deduplicated ? "Event deduplicated" : "Trigger event dispatched",
        description: `Mode: ${res.changeStreamMode}`,
        variant: res.deduplicated ? "warning" : "success",
      });
    },
    onError: (err) => {
      pushToast({
        title: "Failed to ingest event",
        description: err instanceof Error ? err.message : "Error",
        variant: "error",
      });
    },
  });

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Triggers &amp; Event Simulator</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Fire reactive domain events into <code className="font-mono text-xs">trigger_events</code> and watch the Change-Stream pipeline spawn runs.
          </p>
        </div>
        <Badge variant={metrics?.changeStreams.active ? "success" : "warning"}>
          <Radio className="h-3 w-3" />
          {metrics?.changeStreams.active
            ? "Replica Set Change Stream ACTIVE"
            : "Direct Dispatch Fallback (no replica set)"}
        </Badge>
      </div>

      {/* Animated Pipeline */}
      <Card className="glass-panel">
        <CardContent className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {STAGES.map((stage, idx) => (
              <React.Fragment key={stage}>
                <div
                  className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium transition-all duration-300 ${
                    idx <= activeStage
                      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-400 shadow-[0_0_16px_rgba(16,185,129,0.25)]"
                      : "border-border bg-background/60 text-muted-foreground"
                  }`}
                >
                  {idx <= activeStage ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Zap className="h-3.5 w-3.5" />
                  )}
                  <span>{stage}</span>
                </div>
                {idx < STAGES.length - 1 && (
                  <ArrowRight className="hidden h-4 w-4 text-muted-foreground sm:block" />
                )}
              </React.Fragment>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-6 text-[11px] text-muted-foreground">
            <span>
              Event → Pending p50:{" "}
              <strong className="font-mono text-foreground">
                {metrics?.latency.eventToPending.p50Ms ?? 0}ms
              </strong>
            </span>
            <span>
              Pending → Running p50:{" "}
              <strong className="font-mono text-foreground">
                {metrics?.latency.pendingToRunning.p50Ms ?? 0}ms
              </strong>
            </span>
            <span>
              Stream events seen:{" "}
              <strong className="font-mono text-foreground">
                {metrics?.counters.changeStreamEventsSeen ?? 0}
              </strong>
            </span>
            {lastMode && (
              <span className="font-mono text-primary">Last mode: {lastMode}</span>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Compose Domain Event</CardTitle>
            <CardDescription>
              Published workflows matching <code className="font-mono">eventType</code> start automatically.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                fireMutation.mutate();
              }}
            >
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Event Type</Label>
                  <Input
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value)}
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label>Dedupe Key</Label>
                  <Input
                    value={dedupeKey}
                    onChange={(e) => setDedupeKey(e.target.value)}
                    className="font-mono text-xs"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label>Payload (JSON)</Label>
                <Textarea
                  value={payloadText}
                  onChange={(e) => setPayloadText(e.target.value)}
                  className="min-h-[130px] font-mono text-xs"
                />
              </div>
              <Button type="submit" disabled={fireMutation.isPending || !activeTenant}>
                <Send className="h-3.5 w-3.5" />
                {fireMutation.isPending ? "Sending…" : "Fire Trigger Event"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Recent Trigger Events ({events.length})</CardTitle>
          </CardHeader>
          <CardContent className="max-h-80 space-y-2 overflow-y-auto">
            {events.length === 0 ? (
              <p className="text-xs text-muted-foreground">No events ingested yet.</p>
            ) : (
              events.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-lg border border-border bg-background/60 p-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-primary">{ev.type}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {formatRelativeTime(ev.createdAt)}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-muted-foreground">
                    dedupe: {ev.dedupeKey} · source: {ev.source}
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
