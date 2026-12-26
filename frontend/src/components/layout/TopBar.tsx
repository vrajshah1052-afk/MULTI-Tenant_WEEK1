import * as React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  ChevronDown,
  Database,
  Layers,
  Moon,
  Search,
  Sun,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function buildBreadcrumbs(pathname: string): Array<{ label: string; to?: string }> {
  if (pathname === "/") return [{ label: "Dashboard" }];
  if (pathname.startsWith("/workflows/")) {
    return [
      { label: "Dashboard", to: "/" },
      { label: "Workflow Editor" },
    ];
  }
  if (pathname.startsWith("/tenants")) return [{ label: "Tenants & Isolation" }];
  if (pathname.startsWith("/api-keys")) return [{ label: "API Keys" }];
  if (pathname.startsWith("/playground")) return [{ label: "Rate-Limit Lab" }];
  if (pathname.startsWith("/settings")) return [{ label: "Settings" }];
  return [{ label: "Flowcraft" }];
}

export function TopBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const activeTenant = useAppStore((s) => s.activeTenant);
  const setActiveTenant = useAppStore((s) => s.setActiveTenant);
  const setCommandOpen = useAppStore((s) => s.setCommandOpen);
  const pushToast = useAppStore((s) => s.pushToast);

  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);

  const { data: tenants = [] } = useQuery({
    queryKey: ["tenants"],
    queryFn: api.tenants.list,
  });

  React.useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const crumbs = buildBreadcrumbs(location.pathname);

  const selectTenant = (t: (typeof tenants)[number]) => {
    setActiveTenant(t);
    setMenuOpen(false);
    void queryClient.invalidateQueries();
    pushToast({
      title: `Switched to ${t.name}`,
      description: `Isolation: ${t.isolationMode} (${t.databaseName})`,
      variant: "success",
    });
  };

  return (
    <header className="glass-panel sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-border px-4 md:px-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm">
        {crumbs.map((c, idx) => (
          <React.Fragment key={c.label}>
            {idx > 0 && <span className="text-muted-foreground">/</span>}
            {c.to ? (
              <button
                onClick={() => navigate(c.to!)}
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                {c.label}
              </button>
            ) : (
              <span className="font-semibold tracking-tight">{c.label}</span>
            )}
          </React.Fragment>
        ))}
      </nav>

      <div className="flex items-center gap-2">
        <button
          onClick={() => setCommandOpen(true)}
          className="hidden items-center gap-2 rounded-lg border border-border bg-background/60 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground sm:flex"
          aria-label="Open command palette"
        >
          <Search className="h-3.5 w-3.5" />
          <span>Search…</span>
          <kbd className="ml-2 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
            Ctrl+K
          </kbd>
        </button>

        {/* Tenant Switcher */}
        <div className="relative" ref={menuRef}>
          <button
            onClick={() => setMenuOpen((o) => !o)}
            className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium shadow-sm transition-colors hover:border-primary/40"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            aria-label="Switch active tenant"
          >
            <Building2 className="h-3.5 w-3.5 text-primary" />
            <span className="max-w-[140px] truncate">
              {activeTenant?.name ?? "Select Tenant"}
            </span>
            {activeTenant && (
              <Badge
                variant={
                  activeTenant.isolationMode === "dedicated-db"
                    ? "info"
                    : "secondary"
                }
                className="hidden px-1.5 py-0 text-[10px] sm:inline-flex"
              >
                {activeTenant.isolationMode === "dedicated-db"
                  ? "Dedicated DB"
                  : "Discriminator"}
              </Badge>
            )}
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          </button>

          {menuOpen && (
            <div
              role="listbox"
              className="absolute right-0 mt-2 w-72 rounded-xl border border-border bg-popover p-1.5 shadow-xl"
            >
              <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Active Tenant Context
              </div>
              {tenants.map((t) => {
                const selected = t.id === activeTenant?.id;
                return (
                  <button
                    key={t.id}
                    role="option"
                    aria-selected={selected}
                    onClick={() => selectTenant(t)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                      selected
                        ? "bg-primary/15 text-foreground"
                        : "hover:bg-accent"
                    )}
                  >
                    <div className="min-w-0 pr-2">
                      <div className="flex items-center gap-1.5 font-medium">
                        {t.isolationMode === "dedicated-db" ? (
                          <Database className="h-3 w-3 shrink-0 text-blue-400" />
                        ) : (
                          <Layers className="h-3 w-3 shrink-0 text-indigo-400" />
                        )}
                        <span className="truncate">{t.name}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                        {t.databaseName} · {t.planTier}
                      </div>
                    </div>
                    <Badge
                      variant={
                        t.status === "suspended"
                          ? "destructive"
                          : t.isolationMode === "dedicated-db"
                            ? "info"
                            : "outline"
                      }
                      className="shrink-0 text-[10px]"
                    >
                      {t.status === "suspended" ? "suspended" : t.isolationMode}
                    </Badge>
                  </button>
                );
              })}
              <div className="mt-1 border-t border-border pt-1">
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    navigate("/tenants");
                  }}
                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-primary hover:bg-accent"
                >
                  Manage tenants &amp; isolation →
                </button>
              </div>
            </div>
          )}
        </div>

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={toggleTheme}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
        >
          {theme === "dark" ? (
            <Sun className="h-4 w-4" />
          ) : (
            <Moon className="h-4 w-4" />
          )}
        </Button>
      </div>
    </header>
  );
}
