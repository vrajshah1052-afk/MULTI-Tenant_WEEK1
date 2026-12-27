import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Flame, RotateCcw, ShieldAlert } from "lucide-react";
import type { ChaosPreset } from "@flowcraft/shared";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";

const PRESETS: Array<{ id: ChaosPreset; label: string; desc: string }> = [
  { id: "happy_path", label: "Happy Path", desc: "All partner endpoints succeed cleanly" },
  { id: "payment_fails", label: "Payment Fails", desc: "Charge returns 503 → releases inventory" },
  { id: "shipment_timeout", label: "Shipment Times Out", desc: "Shipping stalls → refunds & releases" },
  { id: "refund_fails", label: "Refund Fails", desc: "Compensation fails → manual intervention" },
];

export function ChaosLabPage() {
  const activeTenant = useAppStore((s) => s.activeTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const { data: chaos, refetch } = useQuery({
    queryKey: ["chaos", activeTenant?.id],
    queryFn: () => api.chaos.get(activeTenant?.id),
    enabled: Boolean(activeTenant),
  });

  const [failRate, setFailRate] = React.useState(0);
  const [latencyMs, setLatencyMs] = React.useState(20);
  const [timeoutMs, setTimeoutMs] = React.useState(0);
  const [failComp, setFailComp] = React.useState(false);

  React.useEffect(() => {
    if (!chaos) return;
    setFailRate(chaos.failRate);
    setLatencyMs(chaos.latencyMs);
    setTimeoutMs(chaos.timeoutMs);
    setFailComp(chaos.failCompensation);
  }, [chaos]);

  const applyPreset = useMutation({
    mutationFn: (preset: ChaosPreset) =>
      api.chaos.update({ tenantId: activeTenant?.id, preset }),
    onSuccess: (next) => {
      void refetch();
      pushToast({
        title: "Chaos preset applied",
        description: `Fail comp: ${next.failCompensation ? "ON" : "OFF"} · timeout: ${next.timeoutMs}ms`,
        variant: "warning",
      });
    },
    onError: (err) => {
      pushToast({
        title: "mock-partners unreachable",
        description: err instanceof Error ? err.message : "Start mock-partners service on :4100",
        variant: "error",
      });
    },
  });

  const saveCustom = useMutation({
    mutationFn: () =>
      api.chaos.update({
        tenantId: activeTenant?.id,
        failRate,
        latencyMs,
        timeoutMs,
        failCompensation: failComp,
      }),
    onSuccess: () => {
      void refetch();
      pushToast({ title: "Chaos configuration saved", variant: "success" });
    },
  });

  const resetMutation = useMutation({
    mutationFn: () => api.chaos.reset(activeTenant?.id ?? "default"),
    onSuccess: () => {
      void refetch();
      pushToast({ title: "Chaos reset to healthy defaults", variant: "success" });
    },
  });

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Flame className="h-6 w-6 text-amber-500" /> Chaos Lab
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Per-tenant fault injection for <code className="font-mono text-xs">mock-partners</code> scoped strictly to{" "}
            <span className="font-medium text-foreground">{activeTenant?.name ?? "—"}</span>.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => resetMutation.mutate()}>
          <RotateCcw className="h-3.5 w-3.5" /> Reset All Faults
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            onClick={() => applyPreset.mutate(p.id)}
            className="rounded-xl border border-border bg-card p-4 text-left transition-all hover:border-amber-500/50 hover:bg-amber-500/5"
          >
            <div className="text-sm font-semibold">{p.label}</div>
            <p className="mt-1 text-[11px] text-muted-foreground">{p.desc}</p>
          </button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Custom Fault Parameters</CardTitle>
          <CardDescription>Tune failure probability, latency, timeout, and compensation faults.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-3">
            <div className="space-y-2">
              <Label>Random Fail Rate: {Math.round(failRate * 100)}%</Label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={failRate}
                onChange={(e) => setFailRate(Number(e.target.value))}
                className="w-full accent-primary"
              />
            </div>
            <div className="space-y-1">
              <Label>Added Latency (ms)</Label>
              <Input
                type="number"
                min={0}
                max={5000}
                value={latencyMs}
                onChange={(e) => setLatencyMs(Number(e.target.value) || 0)}
                className="font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label>Failure Timeout (ms)</Label>
              <Input
                type="number"
                min={0}
                max={15000}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value) || 0)}
                className="font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-muted/30 p-3.5">
            <div className="flex items-center gap-2 text-xs">
              <ShieldAlert className="h-4 w-4 text-rose-400" />
              <span>Fail Refund Compensation (<code className="font-mono">/payments/refund</code> returns 503)</span>
            </div>
            <button
              type="button"
              onClick={() => setFailComp((v) => !v)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${
                failComp
                  ? "border-rose-500/50 bg-rose-500/20 text-rose-300"
                  : "border-border bg-card text-muted-foreground"
              }`}
            >
              {failComp ? "ENABLED" : "Disabled"}
            </button>
          </div>

          <div className="flex items-center justify-between">
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(chaos?.failEndpoints ?? {})
                .filter(([, v]) => v)
                .map(([ep]) => (
                  <Badge key={ep} variant="destructive" className="font-mono text-[10px]">
                    FAIL {ep}
                  </Badge>
                ))}
              {chaos?.failCompensation && (
                <Badge variant="warning" className="text-[10px]">
                  FAIL COMPENSATION
                </Badge>
              )}
            </div>
            <Button onClick={() => saveCustom.mutate()} disabled={saveCustom.isPending}>
              Save Chaos Config
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
