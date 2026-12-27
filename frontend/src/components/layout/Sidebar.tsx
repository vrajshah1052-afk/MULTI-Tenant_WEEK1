import { NavLink, useLocation } from "react-router-dom";
import {
  Activity,
  Database,
  Flame,
  Gauge,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Radio,
  Settings,
  Swords,
  Workflow,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/appStore";

const NAV_ITEMS = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { to: "/runs", label: "Runs", icon: Play },
  { to: "/triggers", label: "Triggers", icon: Radio },
  { to: "/chaos", label: "Chaos Lab", icon: Flame },
  { to: "/state-machines", label: "State Machines", icon: Workflow },
  { to: "/showcase/duel", label: "Isolation Duel", icon: Swords },
  { to: "/tenants", label: "Tenants & Isolation", icon: Database },
  { to: "/api-keys", label: "API Keys", icon: KeyRound },
  { to: "/playground", label: "Rate-Limit Lab", icon: Gauge },
  { to: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const setCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const location = useLocation();

  return (
    <aside
      className={cn(
        "relative flex h-screen flex-col border-r border-border bg-card/80 backdrop-blur-md transition-[width] duration-200",
        collapsed ? "w-[68px]" : "w-[236px]"
      )}
      aria-label="Primary navigation"
    >
      <div className="flex h-14 items-center justify-between border-b border-border px-3">
        <NavLink to="/" className="flex items-center gap-2.5 overflow-hidden">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm">
            <GitBranch className="h-4 w-4" />
          </div>
          {!collapsed && (
            <div className="flex flex-col leading-tight">
              <span className="text-sm font-semibold tracking-tight">
                Flowcraft
              </span>
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Saga Engine
              </span>
            </div>
          )}
        </NavLink>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto p-2.5">
        {NAV_ITEMS.map(({ to, label, icon: Icon, exact }) => {
          const isActive = exact
            ? location.pathname === "/"
            : location.pathname.startsWith(to);
          return (
            <NavLink
              key={to}
              to={to}
              title={collapsed ? label : undefined}
              className={cn(
                "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors duration-150",
                isActive
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          );
        })}
      </nav>

      <div className="border-t border-border p-2.5">
        {!collapsed && (
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-2 text-[11px] text-muted-foreground">
            <Activity className="h-3.5 w-3.5 text-emerald-500" />
            <span>Week 2 Engine Live</span>
          </div>
        )}
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="flex w-full items-center justify-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <PanelLeftOpen className="h-4 w-4" />
          ) : (
            <>
              <PanelLeftClose className="h-4 w-4" />
              <span>Collapse</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );
}
