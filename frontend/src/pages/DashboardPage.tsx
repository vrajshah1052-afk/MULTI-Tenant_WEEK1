import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Circle,
  GitBranch,
  KeyRound,
  Plus,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { SagaCompensationPolicy, type WorkflowDTO } from "@flowcraft/shared";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Skeleton } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { formatRelativeTime, truncateHash } from "@/lib/utils";

export function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const activeTenant = useAppStore((s) => s.activeTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<WorkflowDTO | null>(null);
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [policy, setPolicy] = React.useState<SagaCompensationPolicy>(
    SagaCompensationPolicy.BACKWARD_RECOVERY
  );

  const { data: workflows = [], isLoading } = useQuery({
    queryKey: ["workflows", activeTenant?.id],
    queryFn: api.workflows.list,
    enabled: Boolean(activeTenant),
  });

  const { data: overview } = useQuery({
    queryKey: ["dashboard", activeTenant?.id],
    queryFn: api.dashboard.getOverview,
    enabled: Boolean(activeTenant),
    refetchInterval: 4000,
  });
  const stats = overview?.stats;
  const runStats = overview?.runStats;

  const createMutation = useMutation({
    mutationFn: () =>
      api.workflows.create({
        name: name.trim(),
        description: description.trim(),
        compensationPolicy: policy,
      }),
    onSuccess: (wf) => {
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      setCreateOpen(false);
      setName("");
      setDescription("");
      pushToast({ title: "Workflow created", description: wf.name, variant: "success" });
      navigate(`/workflows/${wf.id}`);
    },
    onError: (err) => {
      pushToast({
        title: "Failed to create workflow",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "error",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.workflows.remove(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      setDeleteTarget(null);
      pushToast({ title: "Workflow deleted", variant: "success" });
    },
  });

  const checklist = [
    {
      label: "Tenant isolated & active",
      done: Boolean(activeTenant),
      action: () => navigate("/tenants"),
    },
    {
      label: "At least one valid DAG workflow",
      done: (stats?.validWorkflows ?? 0) > 0,
      action: () => setCreateOpen(true),
    },
    {
      label: "Published immutable workflow version",
      done: (stats?.publishedWorkflows ?? 0) > 0,
      action: () => workflows[0] && navigate(`/workflows/${workflows[0].id}`),
    },
    {
      label: "API key provisioned for programmatic access",
      done: (stats?.activeApiKeys ?? 0) > 0,
      action: () => navigate("/api-keys"),
    },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Workflows</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {activeTenant ? (
              <>
                Workspace <span className="font-medium text-foreground">{activeTenant.name}</span>{" "}
                ·{" "}
                <span className="font-mono text-xs">{activeTenant.databaseName}</span>
              </>
            ) : (
              "Select a tenant from the top bar to manage workflows."
            )}
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)} disabled={!activeTenant}>
          <Plus className="h-4 w-4" />
          New Workflow
        </Button>
      </div>

      {/* Quick stats */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: "Runs Today",
            value: runStats?.runsToday ?? 0,
            sub: `${runStats?.totalRuns ?? 0} total executions`,
            icon: GitBranch,
          },
          {
            label: "Success Rate",
            value: `${runStats?.successRate ?? 100}%`,
            sub: `Avg duration ${runStats?.avgDurationMs ?? 0}ms`,
            icon: CheckCircle2,
          },
          {
            label: "Compensations",
            value: runStats?.compensations ?? 0,
            sub: `${stats?.totalVersions ?? 0} published versions`,
            icon: ShieldCheck,
          },
          {
            label: "Active API Keys",
            value: stats?.activeApiKeys ?? 0,
            sub: `${stats?.totalWorkflows ?? 0} workflows`,
            icon: KeyRound,
          },
        ].map((item) => (
          <Card key={item.label} className="glass-panel">
            <CardContent className="flex items-center justify-between p-5">
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  {item.label}
                </p>
                <p className="mt-1 text-2xl font-bold tabular-nums">
                  {item.value}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {item.sub}
                </p>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/15 text-primary">
                <item.icon className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Workflow cards */}
        <div className="space-y-4 lg:col-span-2">
          {isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-40" />
              <Skeleton className="h-40" />
            </div>
          ) : workflows.length === 0 ? (
            <Card className="border-dashed p-12 text-center">
              <GitBranch className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
              <h3 className="text-base font-semibold">No workflows yet</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Design your first distributed Saga workflow with live cycle detection and validation.
              </p>
              <Button className="mt-4" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                Create First Workflow
              </Button>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {workflows.map((wf) => (
                <Card
                  key={wf.id}
                  className="group cursor-pointer transition-all duration-150 hover:border-primary/50 hover:shadow-lg"
                  onClick={() => navigate(`/workflows/${wf.id}`)}
                >
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-2">
                      <CardTitle className="line-clamp-1 text-sm">
                        {wf.name}
                      </CardTitle>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget(wf);
                        }}
                        className="rounded-md p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                        aria-label={`Delete ${wf.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <CardDescription className="line-clamp-2 min-h-[32px]">
                      {wf.description || "No description provided."}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {wf.validationValid ? (
                        <Badge variant="success">
                          <CheckCircle2 className="h-3 w-3" /> Valid
                        </Badge>
                      ) : (
                        <Badge variant="destructive">
                          <XCircle className="h-3 w-3" /> {wf.validationErrorCount}{" "}
                          error{wf.validationErrorCount === 1 ? "" : "s"}
                        </Badge>
                      )}
                      <Badge variant={wf.status === "published" ? "info" : "secondary"}>
                        {wf.status === "published" ? `v${wf.latestVersion}` : "draft"}
                      </Badge>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {wf.draft.nodes.length} nodes
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between border-t border-border pt-2.5 text-[11px] text-muted-foreground">
                      <span className="font-mono">
                        {truncateHash(wf.latestVersionHash)}
                      </span>
                      <span>Updated {formatRelativeTime(wf.updatedAt)}</span>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>

        {/* Onboarding checklist + Recent Failures */}
        <div className="space-y-4">
          <Card className="glass-panel h-fit">
            <CardHeader>
              <CardTitle className="text-sm">Run Status Breakdown</CardTitle>
              <CardDescription>Live execution counts for active tenant</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {Object.entries(runStats?.byStatus ?? {}).length === 0 ? (
                <p className="text-muted-foreground">No runs recorded yet.</p>
              ) : (
                Object.entries(runStats?.byStatus ?? {}).map(([st, cnt]) => (
                  <div key={st} className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-muted-foreground">{st}</span>
                    <Badge variant="outline">{cnt}</Badge>
                  </div>
                ))
              )}
              {(runStats?.recentFailures ?? []).length > 0 && (
                <div className="mt-3 space-y-1.5 border-t border-border pt-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Recent Failures / Compensations
                  </div>
                  {(runStats?.recentFailures ?? []).slice(0, 4).map((rf) => (
                    <button
                      key={rf.id}
                      onClick={() => navigate(`/runs/${rf.id}`)}
                      className="flex w-full items-center justify-between rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-left text-[11px] hover:border-destructive/40"
                    >
                      <span className="truncate font-mono text-primary">{rf.id}</span>
                      <Badge variant="destructive" className="text-[9px]">
                        {rf.status}
                      </Badge>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="glass-panel h-fit">
            <CardHeader>
              <CardTitle className="text-sm">Week 1 &amp; 2 Readiness</CardTitle>
              <CardDescription>
                Verification checklist for your active tenant workspace
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {checklist.map((c) => (
                <button
                  key={c.label}
                  onClick={c.action}
                  className="flex w-full items-center gap-2.5 rounded-lg border border-border/60 bg-background/50 p-2.5 text-left text-xs transition-colors hover:border-primary/40 hover:bg-accent/50"
                >
                  {c.done ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                  ) : (
                    <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className={c.done ? "text-foreground" : "text-muted-foreground"}>
                    {c.label}
                  </span>
                </button>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Create Dialog */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Workflow"
        description="Starts with a valid Start → End canvas ready to extend."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim().length < 2) return;
            createMutation.mutate();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="wf-name">Workflow Name</Label>
            <Input
              id="wf-name"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Payment Refund Saga"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wf-desc">Description</Label>
            <Textarea
              id="wf-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Briefly describe what this workflow orchestrates."
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wf-policy">Saga Compensation Policy (Week 2 Hook)</Label>
            <Select
              id="wf-policy"
              value={policy}
              onChange={(e) => setPolicy(e.target.value as SagaCompensationPolicy)}
            >
              <option value={SagaCompensationPolicy.BACKWARD_RECOVERY}>
                Backward Recovery (rollback completed steps)
              </option>
              <option value={SagaCompensationPolicy.FORWARD_RETRY}>
                Forward Retry (retry until success)
              </option>
              <option value={SagaCompensationPolicy.MANUAL_INTERVENTION}>
                Manual Intervention
              </option>
              <option value={SagaCompensationPolicy.NONE}>None</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? "Creating…" : "Create & Open Editor"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <Dialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Workflow"
        description={`This permanently removes "${deleteTarget?.name}" and all of its published versions.`}
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => setDeleteTarget(null)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={deleteMutation.isPending}
            onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
          >
            {deleteMutation.isPending ? "Deleting…" : "Delete Permanently"}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
