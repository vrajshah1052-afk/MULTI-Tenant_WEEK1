import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  CheckCircle2,
  Database,
  Gauge,
  Layers,
  Maximize2,
  Minimize2,
  Play,
  Radio,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Swords,
  XCircle,
} from "lucide-react";
import type {
  AttackProbeReportDTO,
  BenchmarkReportDTO,
  ChaosPreset,
  DuelSummaryDTO,
  StorageProofDTO,
} from "@flowcraft/shared";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusChip } from "@/components/runs/StatusChip";
import { RunReplayCanvas } from "@/components/runs/RunReplayCanvas";
import { cn } from "@/lib/utils";

const PRESETS: Array<{ id: ChaosPreset; label: string; key: string }> = [
  { id: "happy_path", label: "Happy Path", key: "1" },
  { id: "payment_fails", label: "Payment Fails", key: "2" },
  { id: "shipment_timeout", label: "Shipment Timeout", key: "3" },
  { id: "refund_fails", label: "Refund Fails", key: "4" },
];

export function IsolationDuelPage() {
  const pushToast = useAppStore((s) => s.pushToast);

  const [preset, setPreset] = React.useState<ChaosPreset>("payment_fails");
  const [presenter, setPresenter] = React.useState(false);
  const [duelId, setDuelId] = React.useState<string | null>(null);
  const [scrubPct, setScrubPct] = React.useState(100);
  const [storageProof, setStorageProof] = React.useState<StorageProofDTO | null>(null);
  const [attackReport, setAttackReport] = React.useState<AttackProbeReportDTO | null>(null);
  const [benchReport, setBenchReport] = React.useState<BenchmarkReportDTO | null>(null);
  const [demoDisabledError, setDemoDisabledError] = React.useState<string | null>(null);

  const { data: duel, refetch: refetchDuel } = useQuery<DuelSummaryDTO>({
    queryKey: ["showcase-duel", duelId],
    queryFn: () => api.showcase.getDuel(duelId!),
    enabled: Boolean(duelId),
    refetchInterval: (q) => (q.state.data?.completed ? false : 900),
  });

  const { data: metrics } = useQuery({
    queryKey: ["metrics-duel"],
    queryFn: api.metrics.get,
    refetchInterval: 2500,
  });

  // Auto-fetch storage proof once duel completes
  React.useEffect(() => {
    if (duel?.completed && duelId && !storageProof) {
      api.showcase
        .getStorageProof(duelId)
        .then(setStorageProof)
        .catch(() => undefined);
    }
  }, [duel?.completed, duelId, storageProof]);

  const startMutation = useMutation({
    mutationFn: () => api.showcase.startDuel({ preset }),
    onSuccess: (res) => {
      setDemoDisabledError(null);
      setDuelId(res.duelId);
      setStorageProof(null);
      setAttackReport(null);
      setScrubPct(100);
      pushToast({
        title: "Isolation Duel launched!",
        description: `acme-shared vs globex-dedicated (${preset})`,
        variant: "success",
      });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : "Failed to start duel";
      setDemoDisabledError(msg);
      pushToast({ title: "Duel blocked", description: msg, variant: "error" });
    },
  });

  const probeMutation = useMutation({
    mutationFn: () => api.showcase.runAttackProbe(duelId!),
    onSuccess: (report) => {
      setAttackReport(report);
      void refetchDuel();
      pushToast({
        title: report.allBlocked
          ? `All ${report.blocked}/${report.total} attacks BLOCKED`
          : "Isolation breach detected!",
        variant: report.allBlocked ? "success" : "error",
      });
    },
  });

  const benchMutation = useMutation({
    mutationFn: () => api.showcase.runBenchmarks(20, "happy_path"),
    onSuccess: (report) => {
      setBenchReport(report);
      pushToast({ title: "20-duel benchmark completed", variant: "success" });
    },
  });

  const resetDuel = () => {
    setDuelId(null);
    setStorageProof(null);
    setAttackReport(null);
    setScrubPct(100);
  };

  // Keyboard shortcuts for Presenter Mode
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        startMutation.mutate();
      } else if (e.key.toLowerCase() === "r") {
        resetDuel();
      } else if (["1", "2", "3", "4"].includes(e.key)) {
        const p = PRESETS[Number(e.key) - 1];
        if (p) setPreset(p.id);
      } else if (e.key.toLowerCase() === "p" && duelId) {
        probeMutation.mutate();
      } else if (e.key.toLowerCase() === "b") {
        benchMutation.mutate();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duelId, preset]);

  const benchData = benchReport
    ? [
        {
          metric: "Event→Pending p50",
          Discriminator: benchReport.metrics.discriminator.eventToPendingP50Ms,
          "Dedicated DB": benchReport.metrics.dedicatedDb.eventToPendingP50Ms,
        },
        {
          metric: "Event→Pending p95",
          Discriminator: benchReport.metrics.discriminator.eventToPendingP95Ms,
          "Dedicated DB": benchReport.metrics.dedicatedDb.eventToPendingP95Ms,
        },
        {
          metric: "Total Run p50",
          Discriminator: benchReport.metrics.discriminator.totalDurationP50Ms,
          "Dedicated DB": benchReport.metrics.dedicatedDb.totalDurationP50Ms,
        },
        {
          metric: "Total Run p95",
          Discriminator: benchReport.metrics.discriminator.totalDurationP95Ms,
          "Dedicated DB": benchReport.metrics.dedicatedDb.totalDurationP95Ms,
        },
      ]
    : [];

  const scrubEvents = <T,>(list: T[]) => {
    if (scrubPct >= 100 || list.length === 0) return list;
    const count = Math.max(1, Math.round((list.length * scrubPct) / 100));
    return list.slice(0, count);
  };

  return (
    <div
      className={cn(
        "mx-auto space-y-5 p-6",
        presenter
          ? "fixed inset-0 z-50 overflow-y-auto bg-background p-8"
          : "max-w-[1600px]"
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <Swords className="h-6 w-6 text-primary" />
            <h1 className={cn("font-bold tracking-tight", presenter ? "text-3xl" : "text-2xl")}>
              Isolation Duel
            </h1>
            <Badge variant="default">Mid-Review Showcase</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Identical Order Fulfilment Saga executed concurrently across{" "}
            <strong className="text-foreground">Shared DB (discriminator)</strong> vs{" "}
            <strong className="text-foreground">Dedicated DB (tenant_globex)</strong>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPresenter((v) => !v)}
          >
            {presenter ? (
              <>
                <Minimize2 className="h-4 w-4" /> Exit Presenter
              </>
            ) : (
              <>
                <Maximize2 className="h-4 w-4" /> Presenter Mode
              </>
            )}
          </Button>
        </div>
      </div>

      {demoDisabledError && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
          <strong>Showcase API note:</strong> {demoDisabledError}. Ensure{" "}
          <code className="font-mono">PLATFORM_DEMO_MODE=true</code> is enabled on the backend and demo tenants are seeded.
        </div>
      )}

      {/* Verdict Bar */}
      <Card className="glass-panel border-primary/30">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs font-medium">
          {[
            {
              label: "Outcomes identical",
              ok: duel?.verdict.outcomesIdentical ?? null,
            },
            {
              label: "Compensation order identical",
              ok: duel?.verdict.compensationOrderIdentical ?? null,
            },
            {
              label: "Data physically isolated",
              ok: storageProof?.physicallyIsolated ?? duel?.verdict.dataPhysicallyIsolated ?? null,
            },
            {
              label: attackReport
                ? `Cross-tenant attempts blocked ${attackReport.blocked}/${attackReport.total}`
                : "Cross-tenant attack probe",
              ok: attackReport ? attackReport.allBlocked : null,
            },
          ].map((v) => (
            <div
              key={v.label}
              className={cn(
                "flex items-center gap-2 rounded-full border px-3 py-1.5",
                v.ok === true
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
                  : v.ok === false
                    ? "border-destructive/40 bg-destructive/15 text-destructive"
                    : "border-border bg-muted/40 text-muted-foreground"
              )}
            >
              {v.ok === true ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : v.ok === false ? (
                <XCircle className="h-3.5 w-3.5" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 opacity-60" />
              )}
              <span>{v.label}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Center Control Spine */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => setPreset(p.id)}
                className={cn(
                  "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                  preset === p.id
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:bg-accent"
                )}
              >
                <kbd className="mr-1.5 rounded bg-muted px-1 font-mono text-[10px]">{p.key}</kbd>
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => startMutation.mutate()} disabled={startMutation.isPending}>
              <Play className="h-4 w-4" />
              {startMutation.isPending ? "Launching…" : "Start Duel (Space)"}
            </Button>
            <Button
              variant="outline"
              disabled={!duelId || probeMutation.isPending}
              onClick={() => probeMutation.mutate()}
            >
              <ShieldAlert className="h-4 w-4" />
              Attack Probe (P)
            </Button>
            <Button
              variant="outline"
              disabled={benchMutation.isPending}
              onClick={() => benchMutation.mutate()}
            >
              <Gauge className="h-4 w-4" />
              {benchMutation.isPending ? "Running 20…" : "Benchmark (B)"}
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={resetDuel} title="Reset (R)">
              <RotateCcw className="h-4 w-4" />
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Synchronized Split View */}
      <div className="grid gap-4 lg:grid-cols-2">
        {[
          {
            title: "acme-shared",
            badge: "Shared DB • discriminator",
            icon: Layers,
            accent: "text-indigo-400",
            side: duel?.left,
          },
          {
            title: "globex-dedicated",
            badge: "Dedicated DB • tenant_globex",
            icon: Database,
            accent: "text-blue-400",
            side: duel?.right,
          },
        ].map((pane) => (
          <Card key={pane.title} className="overflow-hidden">
            <CardHeader className="flex-row items-center justify-between border-b border-border py-3">
              <div className="flex items-center gap-2">
                <pane.icon className={cn("h-4 w-4", pane.accent)} />
                <CardTitle className="text-sm">{pane.title}</CardTitle>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {pane.badge}
                </Badge>
              </div>
              {pane.side && <StatusChip status={pane.side.status} />}
            </CardHeader>
            <div className="h-[220px]">
              <RunReplayCanvas
                graph={
                  pane.side
                    ? {
                        nodes: pane.side.steps.map((s, i) => ({
                          id: s.nodeId,
                          type: s.type,
                          position: { x: i * 180, y: 60 },
                          data: { label: s.label, triggerType: "manual" } as never,
                        })),
                        edges: pane.side.steps.slice(0, -1).map((s, i) => ({
                          id: `de_${pane.title}_${i}`,
                          source: s.nodeId,
                          target: pane.side!.steps[i + 1].nodeId,
                        })),
                        adjacency: {},
                        topologicalOrder: pane.side.steps.map((s) => s.nodeId),
                        parallelLayers: [],
                        entryNodeId: pane.side.steps[0]?.nodeId ?? "",
                        terminalNodeIds: [],
                        hash: pane.side.graphHash,
                      }
                    : null
                }
                steps={pane.side?.steps ?? []}
                compact
              />
            </div>
            <CardContent className="border-t border-border p-3 font-mono text-[10px]">
              <div className="mb-1.5 flex justify-between text-muted-foreground">
                <span>DB: {pane.side?.databaseName ?? "—"}</span>
                <span>
                  {pane.side?.durationMs !== null && pane.side?.durationMs !== undefined
                    ? `${pane.side.durationMs}ms`
                    : "awaiting run"}
                </span>
              </div>
              <div className="max-h-24 space-y-1 overflow-y-auto">
                {scrubEvents(pane.side?.events ?? []).map((ev) => (
                  <div key={ev.id} className="truncate text-muted-foreground">
                    <span className="text-foreground">#{ev.seq}</span> {ev.message}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Synchronized timeline scrubber */}
      {duel && (
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-xs">
          <span className="shrink-0 font-medium text-muted-foreground">Sync Scrubber</span>
          <input
            type="range"
            min={10}
            max={100}
            value={scrubPct}
            onChange={(e) => setScrubPct(Number(e.target.value))}
            className="flex-1 accent-primary"
          />
          <span className="w-10 text-right font-mono">{scrubPct}%</span>
        </div>
      )}

      {/* Storage X-Ray & Change-Stream Strip */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Storage X-Ray (Physical Placement Proof)</CardTitle>
            <CardDescription>
              Direct database inspection confirming zero foreign documents in either mode
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            {storageProof ? (
              <>
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-3 text-xs">
                  <div className="font-mono font-semibold text-indigo-300">
                    {storageProof.shared.databaseName}
                  </div>
                  <div className="mt-2 space-y-1 font-mono text-[10px]">
                    {storageProof.shared.collections.map((c) => (
                      <div key={c.name} className="flex justify-between">
                        <span>{c.name}</span>
                        <span>
                          {c.tenantDocCount} own · {c.foreignDocCount} foreign
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-3 text-xs">
                  <div className="font-mono font-semibold text-blue-300">
                    {storageProof.dedicated.databaseName}
                  </div>
                  <div className="mt-2 space-y-1 font-mono text-[10px]">
                    {storageProof.dedicated.collections.map((c) => (
                      <div key={c.name} className="flex justify-between">
                        <span>{c.name}</span>
                        <span>
                          {c.tenantDocCount} own · {c.foreignDocCount} foreign
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <p className="col-span-2 text-xs text-muted-foreground">
                Start a duel to generate live storage placement proof.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Radio className="h-4 w-4 text-emerald-400" />
              Single Client-Level Change Stream
            </CardTitle>
            <CardDescription>
              One watcher observes events from both <code className="font-mono">flowcraft_control</code> and <code className="font-mono">tenant_*</code>
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-1.5">
            {(metrics?.changeStreams.recentEvents ?? []).slice(-8).map((ev, i) => (
              <Badge
                key={`${ev.timestamp}-${i}`}
                variant={ev.nsDb.startsWith("tenant_") ? "info" : "secondary"}
                className="font-mono text-[10px]"
              >
                {ev.nsDb}.{ev.collection}
              </Badge>
            ))}
            {(metrics?.changeStreams.recentEvents ?? []).length === 0 && (
              <span className="text-xs text-muted-foreground">
                {metrics?.changeStreams.active
                  ? "Watching replica set oplog…"
                  : "Replica set stream inactive (standalone Mongo fallback active)."}
              </span>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Attack Probe Results */}
      {attackReport && (
        <Card className="border-emerald-500/40 bg-emerald-500/5">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">
              Cross-Tenant Attack Probe — {attackReport.blocked}/{attackReport.total} BLOCKED
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 md:grid-cols-2 lg:grid-cols-4">
            {attackReport.attempts.map((a, idx) => (
              <div
                key={`${a.direction}-${a.action}-${idx}`}
                className="rounded-lg border border-border bg-card p-2.5 text-xs"
              >
                <div className="flex items-center justify-between font-medium">
                  <span className="flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                    {a.action}
                  </span>
                  <Badge variant={a.blocked ? "success" : "destructive"} className="text-[9px]">
                    {a.blocked ? "BLOCKED" : "LEAK"}
                  </Badge>
                </div>
                <div className="mt-1 font-mono text-[9px] text-muted-foreground">
                  {a.direction.replace(/_/g, " ")}
                </div>
                <div className="mt-1 text-[10px] text-muted-foreground">{a.blockedBy}</div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Benchmark Chart */}
      {benchReport && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">
              Latency Benchmark ({benchReport.iterations} duels per mode, ms)
            </CardTitle>
            <CardDescription>{benchReport.tradeOffNote}</CardDescription>
          </CardHeader>
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={benchData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                <XAxis dataKey="metric" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    background: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "8px",
                    fontSize: "12px",
                  }}
                />
                <Legend />
                <Bar dataKey="Discriminator" fill="#6366f1" radius={[6, 6, 0, 0]} />
                <Bar dataKey="Dedicated DB" fill="#3b82f6" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
