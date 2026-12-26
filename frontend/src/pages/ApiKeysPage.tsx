import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { ALL_API_KEY_SCOPES, type ApiKeyDTO, type ApiKeyScope } from "@flowcraft/shared";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { formatRelativeTime } from "@/lib/utils";

export function ApiKeysPage() {
  const queryClient = useQueryClient();
  const activeTenant = useAppStore((s) => s.activeTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [revealKey, setRevealKey] = React.useState<{
    name: string;
    plaintext: string;
  } | null>(null);
  const [revokeTarget, setRevokeTarget] = React.useState<ApiKeyDTO | null>(null);

  const [name, setName] = React.useState("");
  const [expiresInDays, setExpiresInDays] = React.useState<string>("90");
  const [scopes, setScopes] = React.useState<ApiKeyScope[]>([
    "workflows:read",
    "workflows:write",
    "workflows:publish",
  ]);

  const { data: keys = [] } = useQuery({
    queryKey: ["api-keys", activeTenant?.id],
    queryFn: api.apiKeys.list,
    enabled: Boolean(activeTenant),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.apiKeys.create({
        name: name.trim(),
        scopes,
        expiresInDays: expiresInDays ? Number.parseInt(expiresInDays, 10) : null,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      setCreateOpen(false);
      setName("");
      setRevealKey({ name: res.key.name, plaintext: res.plaintextKey });
    },
    onError: (err) => {
      pushToast({
        title: "Failed to create API key",
        description: err instanceof Error ? err.message : "Error",
        variant: "error",
      });
    },
  });

  const rotateMutation = useMutation({
    mutationFn: (id: string) => api.apiKeys.rotate(id, 86_400),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
      setRevealKey({
        name: res.newKey.key.name,
        plaintext: res.newKey.plaintextKey,
      });
      pushToast({
        title: "Key rotated with 24h grace window",
        description: "Old key remains active until grace period expires.",
        variant: "success",
      });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.apiKeys.revoke(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
      setRevokeTarget(null);
      pushToast({ title: "API key revoked", variant: "success" });
    },
  });

  const toggleScope = (scope: ApiKeyScope) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">API Keys</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            HMAC-SHA256 hashed credentials verified with <code className="font-mono text-xs">timingSafeEqual</code>. Plaintext keys are revealed exactly once.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)} disabled={!activeTenant}>
          <Plus className="h-4 w-4" />
          Create API Key
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">
            Keys for {activeTenant?.name ?? "—"} ({keys.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {keys.length === 0 ? (
            <div className="p-10 text-center">
              <KeyRound className="mx-auto mb-2 h-7 w-7 text-muted-foreground" />
              <p className="text-sm font-medium">No API keys yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Provision a scoped key in format{" "}
                <code className="font-mono">wf_live_&lt;prefix&gt;_&lt;secret&gt;</code>.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-y border-border bg-muted/40 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-5 py-3">Name / Key</th>
                    <th className="px-4 py-3">Scopes</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Last Used</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {keys.map((k) => (
                    <tr key={k.id} className="hover:bg-muted/20">
                      <td className="px-5 py-3.5">
                        <div className="font-medium">{k.name}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                          wf_live_{k.prefix}_••••{k.last4}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex max-w-xs flex-wrap gap-1">
                          {k.scopes.map((s) => (
                            <Badge key={s} variant="outline" className="font-mono text-[10px]">
                              {s}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <Badge
                          variant={
                            k.status === "active"
                              ? "success"
                              : k.status === "rotating"
                                ? "warning"
                                : "destructive"
                          }
                        >
                          {k.status}
                        </Badge>
                        {k.status === "rotating" && k.graceUntil && (
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            Grace ends {new Date(k.graceUntil).toLocaleString()}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-muted-foreground">
                        {formatRelativeTime(k.lastUsedAt)}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="flex justify-end gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={k.status === "revoked" || rotateMutation.isPending}
                            onClick={() => rotateMutation.mutate(k.id)}
                          >
                            <RefreshCw className="h-3 w-3" />
                            Rotate
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:bg-destructive/15"
                            disabled={k.status === "revoked"}
                            onClick={() => setRevokeTarget(k)}
                          >
                            <Ban className="h-3 w-3" />
                            Revoke
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Create Key Dialog */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create API Key"
        description="Assign least-privilege scopes and an optional expiry."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (scopes.length === 0) return;
            createMutation.mutate();
          }}
        >
          <div className="space-y-1">
            <Label>Key Label</Label>
            <Input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. CI Deploy Bot"
            />
          </div>
          <div className="space-y-1">
            <Label>Expiry (days, blank for never)</Label>
            <Input
              type="number"
              min={1}
              max={365}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Scopes</Label>
            <div className="grid grid-cols-2 gap-1.5">
              {ALL_API_KEY_SCOPES.map((scope) => {
                const active = scopes.includes(scope);
                return (
                  <button
                    key={scope}
                    type="button"
                    onClick={() => toggleScope(scope)}
                    className={`rounded-lg border px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors ${
                      active
                        ? "border-primary/50 bg-primary/15 text-primary"
                        : "border-border text-muted-foreground hover:bg-accent"
                    }`}
                  >
                    {scope}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createMutation.isPending || scopes.length === 0}>
              {createMutation.isPending ? "Generating…" : "Generate Key"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Reveal Once Dialog */}
      <Dialog
        open={Boolean(revealKey)}
        onClose={() => setRevealKey(null)}
        title="Save Your New API Key"
        description="This plaintext secret is shown ONCE and cannot be retrieved again."
      >
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-600 dark:text-amber-300">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Store this key securely. Only its HMAC-SHA256 hash, prefix, and last 4 characters are saved in MongoDB.
            </span>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-border bg-background p-3">
            <code className="flex-1 break-all font-mono text-xs text-foreground">
              {revealKey?.plaintext}
            </code>
            <Button
              size="icon-sm"
              variant="outline"
              onClick={() => {
                if (!revealKey) return;
                navigator.clipboard.writeText(revealKey.plaintext);
                pushToast({ title: "API key copied to clipboard", variant: "success" });
              }}
              aria-label="Copy API key"
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="flex justify-end">
            <Button onClick={() => setRevealKey(null)}>I have saved this key</Button>
          </div>
        </div>
      </Dialog>

      {/* Revoke Confirm Dialog */}
      <Dialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        title="Revoke API Key"
        description={`Immediately invalidate "${revokeTarget?.name}". Clients using it will receive 401 errors.`}
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => setRevokeTarget(null)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={revokeMutation.isPending}
            onClick={() => revokeTarget && revokeMutation.mutate(revokeTarget.id)}
          >
            Revoke Immediately
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
