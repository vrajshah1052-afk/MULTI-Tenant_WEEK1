import * as React from "react";
import { Command } from "cmdk";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  Database,
  Flame,
  Gauge,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  Moon,
  Play,
  Radio,
  Settings,
  Sun,
  Swords,
  Workflow,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";

export function CommandPalette() {
  const navigate = useNavigate();
  const open = useAppStore((s) => s.commandOpen);
  const setOpen = useAppStore((s) => s.setCommandOpen);
  const activeTenant = useAppStore((s) => s.activeTenant);
  const setActiveTenant = useAppStore((s) => s.setActiveTenant);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  const { data: workflows = [] } = useQuery({
    queryKey: ["workflows", activeTenant?.id],
    queryFn: api.workflows.list,
    enabled: Boolean(activeTenant) && open,
  });

  const { data: recentRuns } = useQuery({
    queryKey: ["runs-palette", activeTenant?.id],
    queryFn: () => api.runs.list({ limit: 10 }),
    enabled: Boolean(activeTenant) && open,
  });

  const latestFailed = recentRuns?.runs.find((r) =>
    ["FAILED", "COMPENSATED", "COMPENSATION_FAILED"].includes(r.status)
  );

  const { data: tenants = [] } = useQuery({
    queryKey: ["tenants"],
    queryFn: api.tenants.list,
    enabled: open,
  });

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!useAppStore.getState().commandOpen);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [setOpen]);

  if (!open) return null;

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-[14vh] backdrop-blur-sm"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <Command label="Global command menu">
          <Command.Input
            autoFocus
            placeholder="Jump to workflow, tenant, or command…"
            className="h-12 w-full border-b border-border bg-transparent px-4 text-sm outline-none placeholder:text-muted-foreground"
          />
          <Command.List className="max-h-80 overflow-y-auto p-2">
            <Command.Empty className="py-8 text-center text-xs text-muted-foreground">
              No matching commands.
            </Command.Empty>

            <Command.Group heading="Navigation" className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {[
                { label: "Dashboard", icon: LayoutDashboard, to: "/" },
                { label: "Runs", icon: Play, to: "/runs" },
                { label: "Open Isolation Duel", icon: Swords, to: "/showcase/duel" },
                { label: "Triggers & Events", icon: Radio, to: "/triggers" },
                { label: "Chaos Lab", icon: Flame, to: "/chaos" },
                { label: "State Machine Explorer", icon: Workflow, to: "/state-machines" },
                { label: "Tenants & Isolation", icon: Database, to: "/tenants" },
                { label: "API Keys", icon: KeyRound, to: "/api-keys" },
                { label: "Rate-Limit Playground", icon: Gauge, to: "/playground" },
                { label: "Settings", icon: Settings, to: "/settings" },
              ].map((item) => (
                <Command.Item
                  key={item.to}
                  value={item.label}
                  onSelect={() => run(() => navigate(item.to))}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium normal-case tracking-normal text-foreground aria-selected:bg-primary/15 aria-selected:text-primary"
                >
                  <item.icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Command.Item>
              ))}
              {latestFailed && (
                <Command.Item
                  value="Open latest failed run"
                  onSelect={() => run(() => navigate(`/runs/${latestFailed.id}`))}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium normal-case tracking-normal text-destructive aria-selected:bg-destructive/15"
                >
                  <Flame className="h-4 w-4" />
                  <span>Open latest failed run ({latestFailed.id})</span>
                </Command.Item>
              )}
            </Command.Group>

            {workflows.length > 0 && (
              <Command.Group heading="Workflows" className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {workflows.map((wf) => (
                  <Command.Item
                    key={wf.id}
                    value={`workflow ${wf.name}`}
                    onSelect={() => run(() => navigate(`/workflows/${wf.id}`))}
                    className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium normal-case tracking-normal text-foreground aria-selected:bg-primary/15 aria-selected:text-primary"
                  >
                    <span className="flex items-center gap-2">
                      <GitBranch className="h-3.5 w-3.5" />
                      {wf.name}
                    </span>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      v{wf.latestVersion || "draft"}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {tenants.length > 0 && (
              <Command.Group heading="Switch Tenant" className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {tenants.map((t) => (
                  <Command.Item
                    key={t.id}
                    value={`tenant ${t.name} ${t.slug}`}
                    onSelect={() =>
                      run(() => {
                        setActiveTenant(t);
                      })
                    }
                    className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium normal-case tracking-normal text-foreground aria-selected:bg-primary/15 aria-selected:text-primary"
                  >
                    <span className="flex items-center gap-2">
                      <Building2 className="h-3.5 w-3.5" />
                      {t.name}
                    </span>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {t.isolationMode}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            <Command.Group heading="Preferences" className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <Command.Item
                value="Toggle theme dark light"
                onSelect={() => run(() => toggleTheme())}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium normal-case tracking-normal text-foreground aria-selected:bg-primary/15 aria-selected:text-primary"
              >
                {theme === "dark" ? (
                  <Sun className="h-4 w-4" />
                ) : (
                  <Moon className="h-4 w-4" />
                )}
                <span>Switch to {theme === "dark" ? "light" : "dark"} theme</span>
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
