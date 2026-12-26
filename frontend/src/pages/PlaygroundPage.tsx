import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Gauge, Play, RotateCcw, Zap } from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";

interface RequestSample {
  id: number;
  status: number;
  remaining: number;
  limit: number;
  durationMs: number;
  store: string;
  retryAfter?: string;
}

export function PlaygroundPage() {
  const activeTenant = useAppStore((s) => s.activeTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const [burstCount, setBurstCount] = React.useState(15);
  const [samples, setSamples] = React.useState<RequestSample[]>([]);
  const [firing, setFiring] = React.useState(false);

  const { data: statusData, refetch } = useQuery({
    queryKey: ["playground-status", activeTenant?.id],
    queryFn: api.playground.status,
    enabled: Boolean(activeTenant),
  });

  const latest = samples[samples.length - 1];
  const limit = latest?.limit ?? statusData?.plan.tenantRequestsPerWindow ?? 30;
  const remaining = latest?.remaining ?? limit;
  const pct = Math.max(0, Math.min(100, Math.round((remaining / Math.max(limit, 1)) * 100)));
  const count200 = samples.filter((s) => s.status === 200).length;
  const count429 = samples.filter((s) => s.status === 429).length;

  const fireBurst = async () => {
    if (!activeTenant || firing) return;
    setFiring(true);
    const n = Math.min(Math.max(burstCount, 1), 60);
    const batch: RequestSample[] = [];
    for (let i = 0; i < n; i++) {
      try {
        const res = await api.playground.ping();
        batch.push({
          id: Date.now() + i,
          status: res.status,
          remaining: Number(res.headers.get("X-RateLimit-Remaining") ?? 0),
          limit: Number(res.headers.get("X-RateLimit-Limit") ?? limit),
          durationMs: res.durationMs,
          store: res.headers.get("X-RateLimit-Store") ?? "memory",
        });
      } catch (err) {
        if (err instanceof ApiClientError) {
          batch.push({
            id: Date.now() + i,
            status: err.status,
            remaining: Number(err.headers.get("X-RateLimit-Remaining") ?? 0),
            limit: Number(err.headers.get("X-RateLimit-Limit") ?? limit),
            durationMs: 0,
            store: err.headers.get("X-RateLimit-Store") ?? "memory",
            retryAfter: err.headers.get("Retry-After") ?? undefined,
          });
        }
      }
      setSamples((prev) => [...prev.slice(-59), batch[batch.length - 1]]);
    }
    setFiring(false);
    void refetch();
    const blocked = batch.filter((b) => b.status === 429).length;
    pushToast({
      title: `Fired ${n} requests`,
      description: blocked > 0 ? `${blocked} throttled with 429` : "All requests accepted (200 OK)",
      variant: blocked > 0 ? "warning" : "success",
    });
  };

  const resetBucket = async () => {
    await api.playground.reset();
    setSamples([]);
    void refetch();
    pushToast({ title: "Tenant rate-limit bucket reset", variant: "success" });
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Rate-Limit Playground</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Fire concurrent bursts against <code className="font-mono text-xs">/api/v1/playground/ping</code> and observe sliding-window 429 behavior.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge
            variant={
              statusData?.metrics.storeMode === "redis" ? "success" : "warning"
            }
          >
            Store: {statusData?.metrics.storeMode ?? "memory"}
          </Badge>
          <Badge variant="outline">
            Plan: {statusData?.plan.label ?? activeTenant?.planTier ?? "—"} ({limit}/min)
          </Badge>
        </div>
      </div>

      {/* Controls */}
      <Card className="glass-panel">
        <CardContent className="flex flex-wrap items-end gap-4 p-5">
          <div className="w-36 space-y-1">
            <Label htmlFor="burst-n">Burst Count (N)</Label>
            <Input
              id="burst-n"
              type="number"
              min={1}
              max={60}
              value={burstCount}
              onChange={(e) => setBurstCount(Number.parseInt(e.target.value, 10) || 1)}
              className="font-mono"
            />
          </div>
          <Button onClick={fireBurst} disabled={firing || !activeTenant}>
            <Zap className="h-4 w-4" />
            {firing ? "Firing…" : `Fire ${burstCount} Requests`}
          </Button>
          <Button variant="outline" onClick={resetBucket} disabled={!activeTenant}>
            <RotateCcw className="h-4 w-4" />
            Reset Bucket
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setBurstCount(limit + 8);
            }}
          >
            <Play className="h-3.5 w-3.5" />
            Preset: Trigger 429 ({limit + 8})
          </Button>
        </CardContent>
      </Card>

      {/* Gauges */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Gauge className="h-4 w-4 text-primary" />
              Remaining Tokens
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-baseline justify-between">
              <span className="text-3xl font-bold tabular-nums">{remaining}</span>
              <span className="font-mono text-xs text-muted-foreground">
                of {limit}
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={`h-full rounded-full transition-all duration-200 ${
                  pct > 40 ? "bg-emerald-500" : pct > 15 ? "bg-amber-500" : "bg-destructive"
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">200 OK Responses</CardTitle>
            <CardDescription>Accepted inside sliding window</CardDescription>
          </CardHeader>
          <CardContent>
            <span className="text-3xl font-bold text-emerald-500 tabular-nums">
              {count200}
            </span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">429 Throttled</CardTitle>
            <CardDescription>Returned with Retry-After header</CardDescription>
          </CardHeader>
          <CardContent>
            <span className="text-3xl font-bold text-destructive tabular-nums">
              {count429}
            </span>
          </CardContent>
        </Card>
      </div>

      {/* 429 Timeline Chart */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Request Status Timeline</CardTitle>
          <CardDescription>
            Green bars = 200 OK · Red bars = 429 Too Many Requests (height represents remaining token budget)
          </CardDescription>
        </CardHeader>
        <CardContent>
          {samples.length === 0 ? (
            <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-border text-xs text-muted-foreground">
              Click “Fire Requests” above to visualize live rate limiting.
            </div>
          ) : (
            <div className="flex h-44 items-end gap-1 rounded-xl border border-border bg-muted/20 p-3">
              {samples.map((s, idx) => {
                const barPct =
                  s.status === 429
                    ? 100
                    : Math.max(12, Math.round((s.remaining / Math.max(s.limit, 1)) * 100));
                return (
                  <div
                    key={`${s.id}-${idx}`}
                    title={`#${idx + 1} · HTTP ${s.status} · rem=${s.remaining}${s.retryAfter ? ` · retry=${s.retryAfter}s` : ""}`}
                    className={`flex-1 rounded-t transition-all duration-150 ${
                      s.status === 429
                        ? "bg-destructive/90 shadow-[0_0_8px_rgba(239,68,68,0.5)]"
                        : "bg-emerald-500/80"
                    }`}
                    style={{ height: `${barPct}%`, minWidth: "4px" }}
                  />
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
