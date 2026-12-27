import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Play } from "lucide-react";
import { api } from "@/lib/api";
import { useAppStore } from "@/stores/appStore";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";

const EXAMPLE_PAYLOADS: Record<string, Record<string, unknown>> = {
  "Order Fulfilment": {
    orderId: "ORD-2048",
    sku: "SKU-PRO-99",
    amount: 249.99,
    customerEmail: "buyer@example.com",
  },
  "Minimal Trigger": {
    source: "studio-launcher",
    timestamp: new Date().toISOString(),
  },
};

export function RunLauncherModal({
  open,
  onClose,
  initialWorkflowId,
}: {
  open: boolean;
  onClose: () => void;
  initialWorkflowId?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const activeTenant = useAppStore((s) => s.activeTenant);
  const pushToast = useAppStore((s) => s.pushToast);

  const { data: workflows = [] } = useQuery({
    queryKey: ["workflows", activeTenant?.id],
    queryFn: api.workflows.list,
    enabled: Boolean(activeTenant) && open,
  });

  const published = workflows.filter((w) => w.status === "published");
  const [workflowId, setWorkflowId] = React.useState(initialWorkflowId ?? "");
  const [payloadText, setPayloadText] = React.useState(
    JSON.stringify(EXAMPLE_PAYLOADS["Order Fulfilment"], null, 2)
  );
  const [idempotencyKey, setIdempotencyKey] = React.useState("");
  const [jsonError, setJsonError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (initialWorkflowId) {
      setWorkflowId(initialWorkflowId);
    } else if (!workflowId && published[0]) {
      setWorkflowId(published[0].id);
    }
  }, [initialWorkflowId, published, workflowId]);

  const launchMutation = useMutation({
    mutationFn: () => {
      const parsed = JSON.parse(payloadText || "{}") as Record<string, unknown>;
      return api.runs.create({
        workflowId,
        input: parsed,
        idempotencyKey: idempotencyKey.trim() || undefined,
      });
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["runs"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      pushToast({
        title: res.deduplicated ? "Idempotent run returned" : "Run started",
        description: res.run.id,
        variant: "success",
      });
      onClose();
      navigate(`/runs/${res.run.id}`);
    },
    onError: (err) => {
      pushToast({
        title: "Failed to start run",
        description: err instanceof Error ? err.message : "Error",
        variant: "error",
      });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      JSON.parse(payloadText || "{}");
      setJsonError(null);
      launchMutation.mutate();
    } catch {
      setJsonError("Invalid JSON payload");
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Launch Workflow Run"
      description="Starts an immutable published version with optional idempotency key."
    >
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-1">
          <Label htmlFor="launcher-wf">Published Workflow</Label>
          <Select
            id="launcher-wf"
            value={workflowId}
            onChange={(e) => setWorkflowId(e.target.value)}
            required
          >
            {published.length === 0 ? (
              <option value="">No published workflows — publish one first</option>
            ) : (
              published.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} (v{w.latestVersion})
                </option>
              ))
            )}
          </Select>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <Label htmlFor="launcher-json">Input Payload (JSON)</Label>
            <div className="flex gap-1.5">
              {Object.entries(EXAMPLE_PAYLOADS).map(([label, sample]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => {
                    setPayloadText(JSON.stringify(sample, null, 2));
                    setJsonError(null);
                  }}
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <Textarea
            id="launcher-json"
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            className="min-h-[120px] font-mono text-xs"
          />
          {jsonError && <p className="text-[11px] text-destructive">{jsonError}</p>}
        </div>

        <div className="space-y-1">
          <Label htmlFor="launcher-idem">Idempotency Key (optional)</Label>
          <Input
            id="launcher-idem"
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            placeholder="e.g. order-2048-attempt-1"
            className="font-mono text-xs"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!workflowId || launchMutation.isPending}
          >
            <Play className="h-3.5 w-3.5" />
            {launchMutation.isPending ? "Starting…" : "Start Run"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
