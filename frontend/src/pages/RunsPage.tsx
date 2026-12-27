import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Activity, Play, Search } from "lucide-react";
import { RUN_STATUSES, type RunStatus } from "@flowcraft/shared";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Button } from "@/components/ui/button";
import { Card, CardContent, Skeleton } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { StatusChip } from "@/components/runs/StatusChip";
import { RunLauncherModal } from "@/components/runs/RunLauncherModal";
import { formatRelativeTime } from "@/lib/utils";

export function RunsPage() {
  const navigate = useNavigate();
  const activeTenant = useAppStore((s) => s.activeTenant);

  const [statusFilter, setStatusFilter] = React.useState<RunStatus | "">("");
  const [triggerFilter, setTriggerFilter] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [launcherOpen, setLauncherOpen] = React.useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ["runs", activeTenant?.id, statusFilter, triggerFilter, search],
    queryFn: () =>
      api.runs.list({
        status: statusFilter,
        triggerType: triggerFilter || undefined,
        search: search || undefined,
      }),
    enabled: Boolean(activeTenant),
    refetchInterval: 3000,
  });

  const runs = data?.runs ?? [];

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Workflow Runs</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live-updating executions for{" "}
            <span className="font-medium text-foreground">{activeTenant?.name ?? "—"}</span>{" "}
            ({data?.total ?? 0} total)
          </p>
        </div>
        <Button onClick={() => setLauncherOpen(true)} disabled={!activeTenant}>
          <Play className="h-4 w-4" />
          Run Workflow
        </Button>
      </div>

      <Card className="glass-panel">
        <CardContent className="flex flex-wrap items-center gap-3 p-4">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search run ID, workflow, idempotency key…"
              className="pl-9 text-xs"
            />
          </div>
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as RunStatus | "")}
            className="w-44 text-xs"
          >
            <option value="">All statuses</option>
            {RUN_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
          <Select
            value={triggerFilter}
            onChange={(e) => setTriggerFilter(e.target.value)}
            className="w-40 text-xs"
          >
            <option value="">All triggers</option>
            <option value="manual">Manual</option>
            <option value="event">Event (Stream)</option>
            <option value="showcase">Showcase Duel</option>
          </Select>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="space-y-2 p-5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : runs.length === 0 ? (
            <div className="p-12 text-center">
              <Activity className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
              <p className="text-sm font-semibold">No runs match your filter</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Launch a published workflow manually or fire an event from the Triggers simulator.
              </p>
              <Button className="mt-4" onClick={() => setLauncherOpen(true)}>
                <Play className="h-4 w-4" />
                Launch Run
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/40 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-5 py-3">Run ID</th>
                    <th className="px-4 py-3">Workflow</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Trigger</th>
                    <th className="px-4 py-3">Duration</th>
                    <th className="px-5 py-3 text-right">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {runs.map((r) => {
                    const durMs =
                      r.startedAt && r.endedAt
                        ? new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime()
                        : null;
                    return (
                      <tr
                        key={r.id}
                        onClick={() => navigate(`/runs/${r.id}`)}
                        className="cursor-pointer transition-colors hover:bg-accent/40"
                      >
                        <td className="px-5 py-3.5 font-mono text-[11px] text-primary">
                          {r.id}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="font-medium text-foreground">
                            {r.workflowName}
                          </div>
                          <div className="font-mono text-[10px] text-muted-foreground">
                            v{r.versionNumber} · {r.graphHash.slice(0, 8)}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <StatusChip status={r.status} />
                        </td>
                        <td className="px-4 py-3.5">
                          <Badge variant="outline" className="text-[10px]">
                            {r.trigger.type}
                          </Badge>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[11px] text-muted-foreground">
                          {durMs !== null ? `${durMs}ms` : "—"}
                        </td>
                        <td className="px-5 py-3.5 text-right text-muted-foreground">
                          {formatRelativeTime(r.createdAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <RunLauncherModal open={launcherOpen} onClose={() => setLauncherOpen(false)} />
    </div>
  );
}
