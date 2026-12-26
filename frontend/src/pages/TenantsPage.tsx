import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  CheckCircle2,
  Database,
  Layers,
  Play,
  Plus,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { IsolationMode, LeakTestReport, PlanTier } from "@flowcraft/shared";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";

export function TenantsPage() {
  const queryClient = useQueryClient();
  const activeTenant = useAppStore((s) => s.activeTenant);
  const setActiveTenant = useAppStore((s) => s.setActiveTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [slug, setSlug] = React.useState("");
  const [name, setName] = React.useState("");
  const [mode, setMode] = React.useState<IsolationMode>("discriminator");
  const [plan, setPlan] = React.useState<PlanTier>("pro");
  const [leakReport, setLeakReport] = React.useState<LeakTestReport | null>(null);

  const { data: tenants = [] } = useQuery({
    queryKey: ["tenants"],
    queryFn: api.tenants.list,
  });

  const { data: diagnostics, refetch: refetchDiag } = useQuery({
    queryKey: ["tenants-diagnostics"],
    queryFn: api.tenants.diagnostics,
    refetchInterval: 10_000,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.tenants.create({
        slug: slug.trim().toLowerCase(),
        name: name.trim(),
        isolationMode: mode,
        planTier: plan,
      }),
    onSuccess: (t) => {
      void queryClient.invalidateQueries({ queryKey: ["tenants"] });
      void refetchDiag();
      setCreateOpen(false);
      setSlug("");
      setName("");
      pushToast({
        title: "Tenant provisioned",
        description: `${t.name} (${t.isolationMode})`,
        variant: "success",
      });
    },
    onError: (err) => {
      pushToast({
        title: "Provisioning failed",
        description: err instanceof Error ? err.message : "Error",
        variant: "error",
      });
    },
  });

  const toggleModeMutation = useMutation({
    mutationFn: ({ id, nextMode }: { id: string; nextMode: IsolationMode }) =>
      api.tenants.update(id, { isolationMode: nextMode }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ["tenants"] });
      void refetchDiag();
      if (activeTenant?.id === updated.id) setActiveTenant(updated);
      pushToast({
        title: "Isolation strategy updated",
        description: `${updated.name} → ${updated.isolationMode}`,
        variant: "success",
      });
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "active" | "suspended" }) =>
      api.tenants.update(id, { status }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ["tenants"] });
      if (activeTenant?.id === updated.id) setActiveTenant(updated);
      pushToast({
        title: `Tenant ${updated.status}`,
        description: updated.name,
        variant: updated.status === "active" ? "success" : "warning",
      });
    },
  });

  const leakTestMutation = useMutation({
    mutationFn: api.tenants.runLeakTest,
    onSuccess: (report) => {
      setLeakReport(report);
      void refetchDiag();
      pushToast({
        title: report.overallPassed
          ? "Cross-tenant leak suite PASSED"
          : "Leak detected!",
        description: `${report.assertions.length} assertions in ${report.durationMs}ms`,
        variant: report.overallPassed ? "success" : "error",
      });
    },
  });

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Tenants &amp; Isolation</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Compare discriminator vs. dedicated-DB strategies, inspect LRU pools, and run live cross-tenant leak tests.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => leakTestMutation.mutate()}
            disabled={leakTestMutation.isPending}
          >
            <Play className="h-4 w-4" />
            {leakTestMutation.isPending ? "Running Suite…" : "Run Leak Tests"}
          </Button>
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            New Tenant
          </Button>
        </div>
      </div>

      {/* Diagnostics */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card className="glass-panel">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Layers className="h-4 w-4 text-indigo-400" />
              Discriminator Strategy
            </CardTitle>
            <CardDescription>Shared DB + mandatory tenantId guard</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Tenants</span>
              <span className="font-mono font-semibold">
                {diagnostics?.byMode.discriminator ?? 0}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Query Guard</span>
              <Badge variant="success">Active</Badge>
            </div>
          </CardContent>
        </Card>

        <Card className="glass-panel">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Database className="h-4 w-4 text-blue-400" />
              Dedicated-DB Pool (LRU)
            </CardTitle>
            <CardDescription>Physically isolated tenant_&lt;id&gt; databases</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Active / Max Pools</span>
              <span className="font-mono font-semibold">
                {diagnostics?.strategies.dedicatedDb.pool.activeConnections ?? 0} /{" "}
                {diagnostics?.strategies.dedicatedDb.pool.maxConnections ?? 20}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Cache Hits / Misses</span>
              <span className="font-mono">
                {diagnostics?.strategies.dedicatedDb.pool.cacheHits ?? 0} /{" "}
                {diagnostics?.strategies.dedicatedDb.pool.cacheMisses ?? 0}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card className="glass-panel">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Activity className="h-4 w-4 text-emerald-400" />
              Rate-Limit Backend
            </CardTitle>
            <CardDescription>Redis sliding window with memory fallback</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Active Store</span>
              <Badge
                variant={
                  diagnostics?.rateLimiter.storeMode === "redis"
                    ? "success"
                    : "warning"
                }
              >
                {diagnostics?.rateLimiter.storeMode ?? "memory"}
              </Badge>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Checks / 429s</span>
              <span className="font-mono">
                {diagnostics?.rateLimiter.totalChecks ?? 0} /{" "}
                {diagnostics?.rateLimiter.totalBlocked ?? 0}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Leak Test Report */}
      {leakReport && (
        <Card
          className={
            leakReport.overallPassed
              ? "border-emerald-500/40 bg-emerald-500/5"
              : "border-destructive/40 bg-destructive/5"
          }
        >
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <div className="flex items-center gap-2">
              {leakReport.overallPassed ? (
                <ShieldCheck className="h-5 w-5 text-emerald-500" />
              ) : (
                <ShieldAlert className="h-5 w-5 text-destructive" />
              )}
              <div>
                <CardTitle className="text-sm">
                  Cross-Tenant Leak Test Report —{" "}
                  {leakReport.overallPassed ? "ALL PASSED" : "FAILED"}
                </CardTitle>
                <CardDescription>
                  Executed {leakReport.assertions.length} assertions across both isolation modes in {leakReport.durationMs}ms
                </CardDescription>
              </div>
            </div>
            <Badge variant={leakReport.overallPassed ? "success" : "destructive"}>
              {leakReport.assertions.filter((a) => a.passed).length}/
              {leakReport.assertions.length}
            </Badge>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2 md:grid-cols-2">
              {leakReport.assertions.map((a, i) => (
                <div
                  key={`${a.mode}-${i}`}
                  className="flex items-start gap-2 rounded-lg border border-border bg-card/80 p-2.5 text-xs"
                >
                  {a.passed ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  ) : (
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{a.name}</span>
                      <Badge variant="outline" className="font-mono text-[9px]">
                        {a.mode}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {a.detail}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tenants Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Provisioned Tenants ({tenants.length})</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full text-left text-xs">
            <thead className="border-y border-border bg-muted/40 text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-5 py-3">Tenant</th>
                <th className="px-4 py-3">Database</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Isolation Mode</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {tenants.map((t) => (
                <tr key={t.id} className="hover:bg-muted/20">
                  <td className="px-5 py-3.5">
                    <div className="font-medium text-foreground">{t.name}</div>
                    <div className="font-mono text-[10px] text-muted-foreground">
                      {t.slug} · {t.id}
                    </div>
                  </td>
                  <td className="px-4 py-3.5 font-mono text-[11px] text-muted-foreground">
                    {t.databaseName}
                  </td>
                  <td className="px-4 py-3.5">
                    <Badge variant="outline">{t.planTier}</Badge>
                  </td>
                  <td className="px-4 py-3.5">
                    <Select
                      value={t.isolationMode}
                      onChange={(e) =>
                        toggleModeMutation.mutate({
                          id: t.id,
                          nextMode: e.target.value as IsolationMode,
                        })
                      }
                      className="h-8 w-40 text-xs"
                    >
                      <option value="discriminator">discriminator</option>
                      <option value="dedicated-db">dedicated-db</option>
                    </Select>
                  </td>
                  <td className="px-4 py-3.5">
                    <Badge variant={t.status === "active" ? "success" : "destructive"}>
                      {t.status}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setActiveTenant(t)}
                        disabled={activeTenant?.id === t.id}
                      >
                        {activeTenant?.id === t.id ? "Active" : "Select"}
                      </Button>
                      <Button
                        variant={t.status === "active" ? "ghost" : "secondary"}
                        size="sm"
                        onClick={() =>
                          toggleStatusMutation.mutate({
                            id: t.id,
                            status: t.status === "active" ? "suspended" : "active",
                          })
                        }
                      >
                        {t.status === "active" ? "Suspend" : "Activate"}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Provision Tenant"
        description="Choose between shared discriminator isolation or a dedicated MongoDB database."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
        >
          <div className="space-y-1">
            <Label>Display Name</Label>
            <Input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Helio Health"
            />
          </div>
          <div className="space-y-1">
            <Label>Slug (Subdomain)</Label>
            <Input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="helio-health"
              className="font-mono text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Isolation Mode</Label>
              <Select
                value={mode}
                onChange={(e) => setMode(e.target.value as IsolationMode)}
              >
                <option value="discriminator">Discriminator (Default)</option>
                <option value="dedicated-db">Dedicated DB</option>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Plan Tier</Label>
              <Select
                value={plan}
                onChange={(e) => setPlan(e.target.value as PlanTier)}
              >
                <option value="free">Free (30/min)</option>
                <option value="pro">Pro (120/min)</option>
                <option value="enterprise">Enterprise (600/min)</option>
              </Select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? "Creating…" : "Create Tenant"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
