import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Keyboard, Moon, Server, Sun } from "lucide-react";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";

export function SettingsPage() {
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const activeApiKey = useAppStore((s) => s.activeApiKey);
  const setActiveApiKey = useAppStore((s) => s.setActiveApiKey);

  const { data: health } = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 15_000,
  });

  const shortcuts = [
    ["Ctrl / Cmd + K", "Open global command palette"],
    ["Ctrl / Cmd + Z", "Undo last canvas change (50 steps)"],
    ["Ctrl / Cmd + Y / Shift+Z", "Redo canvas change"],
    ["Ctrl / Cmd + C / V", "Copy and paste selected nodes"],
    ["Ctrl / Cmd + S", "Save workflow draft immediately"],
    ["Backspace / Delete", "Delete selected node or edge"],
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Appearance, optional API key override for testing scopes, and backend health diagnostics.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            {theme === "dark" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            Appearance
          </CardTitle>
          <CardDescription>
            Flowcraft is dark-first with WCAG AA contrast across both themes.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            Current theme: <strong className="text-foreground">{theme}</strong>
          </span>
          <Button variant="outline" size="sm" onClick={toggleTheme}>
            Switch to {theme === "dark" ? "Light" : "Dark"} Mode
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">API Key Override (Optional)</CardTitle>
          <CardDescription>
            Paste a <code className="font-mono text-xs">wf_live_...</code> key to send requests authenticated via API key instead of dashboard header fallback. Kept in memory only (never persisted).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="override-key">X-API-Key Header</Label>
          <div className="flex gap-2">
            <Input
              id="override-key"
              type="password"
              value={activeApiKey}
              onChange={(e) => setActiveApiKey(e.target.value)}
              placeholder="wf_live_..."
              className="font-mono text-xs"
            />
            {activeApiKey && (
              <Button variant="outline" onClick={() => setActiveApiKey("")}>
                Clear
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Server className="h-4 w-4 text-primary" />
            Service Health
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-border p-3 text-xs">
            <div className="text-muted-foreground">API Status</div>
            <div className="mt-1 flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
              {health?.status ?? "checking…"}
            </div>
          </div>
          <div className="rounded-lg border border-border p-3 text-xs">
            <div className="text-muted-foreground">MongoDB</div>
            <div className="mt-1">
              <Badge variant={health?.services.mongodb === "up" ? "success" : "destructive"}>
                {health?.services.mongodb ?? "—"}
              </Badge>
            </div>
          </div>
          <div className="rounded-lg border border-border p-3 text-xs">
            <div className="text-muted-foreground">Rate-Limit Store</div>
            <div className="mt-1">
              <Badge
                variant={
                  health?.services.rateLimitStore === "redis" ? "success" : "warning"
                }
              >
                {health?.services.rateLimitStore ?? "—"}
              </Badge>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Keyboard className="h-4 w-4" />
            Keyboard Shortcuts
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {shortcuts.map(([keys, desc]) => (
            <div
              key={keys}
              className="flex items-center justify-between border-b border-border/60 py-1.5 text-xs last:border-0"
            >
              <span className="text-muted-foreground">{desc}</span>
              <kbd className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[10px]">
                {keys}
              </kbd>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
