import * as React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Database, GitBranch, Layers, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Card, Skeleton } from "@/components/ui/card";

export function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setActiveTenant = useAppStore((s) => s.setActiveTenant);

  const { data: tenants = [], isLoading, error } = useQuery({
    queryKey: ["tenants"],
    queryFn: api.tenants.list,
  });

  const enterTenant = (t: (typeof tenants)[number]) => {
    setActiveTenant(t);
    void queryClient.invalidateQueries();
    navigate("/");
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background p-6">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(99,102,241,0.18),transparent_58%)]" />
      <div className="relative z-10 w-full max-w-2xl">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/25">
            <GitBranch className="h-6 w-6" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight">Flowcraft Studio</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Multi-Tenant Distributed Workflow &amp; Saga Orchestration Engine
          </p>
        </div>

        <Card className="glass-panel p-6 shadow-2xl">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Choose a Tenant Workspace</h2>
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
              Strict Isolation Enabled
            </span>
          </div>

          {isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : error ? (
            <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive">
              Could not reach Flowcraft API. Ensure the backend is running on port 4000 and seeded.
            </div>
          ) : tenants.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center">
              <p className="text-sm font-medium">No tenants found</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Run <code className="font-mono text-primary">npm run seed</code> to load 3 demo tenants.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {tenants.map((t) => (
                <button
                  key={t.id}
                  onClick={() => enterTenant(t)}
                  className="group flex w-full items-center justify-between rounded-xl border border-border bg-background/70 p-4 text-left transition-all hover:border-primary/50 hover:bg-accent/50"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted">
                      {t.isolationMode === "dedicated-db" ? (
                        <Database className="h-5 w-5 text-blue-400" />
                      ) : (
                        <Layers className="h-5 w-5 text-indigo-400" />
                      )}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold">{t.name}</span>
                        <Badge
                          variant={
                            t.isolationMode === "dedicated-db"
                              ? "info"
                              : "secondary"
                          }
                        >
                          {t.isolationMode}
                        </Badge>
                        <Badge variant="outline">{t.planTier}</Badge>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {t.slug} · DB: {t.databaseName}
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-primary" />
                </button>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
