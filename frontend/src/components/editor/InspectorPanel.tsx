import * as React from "react";
import type { Node } from "@xyflow/react";
import { Trash2 } from "lucide-react";
import {
  conditionNodeDataSchema,
  endNodeDataSchema,
  startNodeDataSchema,
  taskNodeDataSchema,
  type ConditionNodeData,
  type EndNodeData,
  type StartNodeData,
  type TaskNodeData,
} from "@flowcraft/shared";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TransformSandboxConsole } from "./TransformSandboxConsole";

export function InspectorPanel({
  node,
  onChange,
  onDelete,
}: {
  node: Node | null;
  onChange: (nodeId: string, nextData: Record<string, unknown>) => void;
  onDelete: (nodeId: string) => void;
}) {
  const fieldErrors = React.useMemo(() => {
    if (!node) return {} as Record<string, string>;
    const schema =
      node.type === "start"
        ? startNodeDataSchema
        : node.type === "task"
          ? taskNodeDataSchema
          : node.type === "condition"
            ? conditionNodeDataSchema
            : endNodeDataSchema;
    const parsed = schema.safeParse(node.data);
    if (parsed.success) return {};
    const map: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      map[issue.path.join(".")] = issue.message;
    }
    return map;
  }, [node]);

  if (!node) {
    return (
      <aside className="flex w-72 shrink-0 flex-col items-center justify-center border-l border-border bg-card/60 p-6 text-center">
        <p className="text-xs font-medium text-muted-foreground">
          Select a node on the canvas to inspect and configure its properties.
        </p>
      </aside>
    );
  }

  const update = (patch: Record<string, unknown>) => {
    const clean = { ...(node.data as Record<string, unknown>) };
    delete clean.invalid;
    delete clean.inCycle;
    delete clean.errorCount;
    onChange(node.id, { ...clean, ...patch });
  };

  const renderStart = () => {
    const d = node.data as unknown as StartNodeData;
    return (
      <>
        <div className="space-y-1">
          <Label>Trigger Type</Label>
          <Select
            value={d.triggerType || "manual"}
            onChange={(e) => update({ triggerType: e.target.value })}
          >
            <option value="manual">Manual</option>
            <option value="webhook">Webhook</option>
            <option value="schedule">Schedule (Cron)</option>
          </Select>
        </div>
        {d.triggerType === "webhook" && (
          <div className="space-y-1">
            <Label>Webhook Path</Label>
            <Input
              value={d.webhookPath ?? ""}
              onChange={(e) => update({ webhookPath: e.target.value })}
              placeholder="/hooks/orders"
              className="font-mono text-xs"
            />
          </div>
        )}
        {d.triggerType === "schedule" && (
          <div className="space-y-1">
            <Label>Cron Expression</Label>
            <Input
              value={d.scheduleCron ?? ""}
              onChange={(e) => update({ scheduleCron: e.target.value })}
              placeholder="*/5 * * * *"
              className="font-mono text-xs"
            />
          </div>
        )}
      </>
    );
  };

  const renderTask = () => {
    const d = node.data as unknown as TaskNodeData;
    const cfg = (d.config ?? {}) as unknown as Record<string, unknown>;
    const updateCfg = (patch: Record<string, unknown>) =>
      update({ config: { ...cfg, ...patch } });

    return (
      <>
        <div className="space-y-1">
          <Label>Task Kind</Label>
          <Select
            value={d.taskKind}
            onChange={(e) => {
              const kind = e.target.value as TaskNodeData["taskKind"];
              const defaultCfg =
                kind === "http"
                  ? { method: "POST", url: "https://api.example.com/hook", headers: {} }
                  : kind === "transform"
                    ? { language: "jsonata", expression: "{}" }
                    : kind === "delay"
                      ? { durationMs: 5000, unit: "s" }
                      : { channel: "slack", recipient: "#ops", template: "Done" };
              update({ taskKind: kind, config: defaultCfg });
            }}
          >
            <option value="http">HTTP / Webhook</option>
            <option value="transform">Transform Script</option>
            <option value="delay">Delay</option>
            <option value="notify">Notify</option>
          </Select>
        </div>

        {d.taskKind === "http" && (
          <>
            <div className="space-y-1">
              <Label>Method</Label>
              <Select
                value={String(cfg.method ?? "POST")}
                onChange={(e) => updateCfg({ method: e.target.value })}
              >
                {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Endpoint URL</Label>
              <Input
                value={String(cfg.url ?? "")}
                onChange={(e) => updateCfg({ url: e.target.value })}
                placeholder="https://api.example.com/step"
                className="font-mono text-xs"
              />
              {fieldErrors["config.url"] && (
                <p className="text-[11px] text-destructive">
                  {fieldErrors["config.url"]}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label>Body Template (JSON)</Label>
              <Textarea
                value={String(cfg.bodyTemplate ?? "")}
                onChange={(e) => updateCfg({ bodyTemplate: e.target.value })}
                placeholder='{"orderId": "{{input.orderId}}"}'
                className="font-mono text-xs"
              />
            </div>
          </>
        )}

        {d.taskKind === "transform" && (
          <>
            <div className="space-y-1">
              <Label>Language</Label>
              <Select
                value={String(cfg.language ?? "jsonata")}
                onChange={(e) => updateCfg({ language: e.target.value })}
              >
                <option value="jsonata">JSONata</option>
                <option value="json-logic">JSON Logic</option>
                <option value="javascript">JavaScript (Worker Sandbox)</option>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Expression</Label>
              <Textarea
                value={String(cfg.expression ?? "")}
                onChange={(e) => updateCfg({ expression: e.target.value })}
                placeholder={
                  String(cfg.language) === "javascript"
                    ? "return { total: input.amount * 1.18 };"
                    : '{"total":"{{input.amount}}"}'
                }
                className="font-mono text-xs"
              />
              {fieldErrors["config.expression"] && (
                <p className="text-[11px] text-destructive">
                  {fieldErrors["config.expression"]}
                </p>
              )}
            </div>
            <TransformSandboxConsole
              language={
                (cfg.language === "javascript" || cfg.language === "json-logic"
                  ? cfg.language
                  : "jsonata")
              }
              expression={String(cfg.expression ?? "")}
            />
          </>
        )}

        {d.taskKind === "delay" && (
          <div className="space-y-1">
            <Label>Duration (ms)</Label>
            <Input
              type="number"
              min={100}
              value={Number(cfg.durationMs ?? 5000)}
              onChange={(e) =>
                updateCfg({ durationMs: Number.parseInt(e.target.value, 10) || 0 })
              }
              className="font-mono text-xs"
            />
            {fieldErrors["config.durationMs"] && (
              <p className="text-[11px] text-destructive">
                {fieldErrors["config.durationMs"]}
              </p>
            )}
          </div>
        )}

        {d.taskKind === "notify" && (
          <>
            <div className="space-y-1">
              <Label>Channel</Label>
              <Select
                value={String(cfg.channel ?? "slack")}
                onChange={(e) => updateCfg({ channel: e.target.value })}
              >
                <option value="slack">Slack</option>
                <option value="email">Email</option>
                <option value="webhook">Webhook</option>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Recipient</Label>
              <Input
                value={String(cfg.recipient ?? "")}
                onChange={(e) => updateCfg({ recipient: e.target.value })}
                placeholder="#ops-alerts"
              />
              {fieldErrors["config.recipient"] && (
                <p className="text-[11px] text-destructive">
                  {fieldErrors["config.recipient"]}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label>Template</Label>
              <Textarea
                value={String(cfg.template ?? "")}
                onChange={(e) => updateCfg({ template: e.target.value })}
              />
              {fieldErrors["config.template"] && (
                <p className="text-[11px] text-destructive">
                  {fieldErrors["config.template"]}
                </p>
              )}
            </div>
          </>
        )}

        <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
          <div className="space-y-1">
            <Label>Timeout (ms)</Label>
            <Input
              type="number"
              value={d.timeoutMs ?? 8000}
              onChange={(e) =>
                update({ timeoutMs: Number.parseInt(e.target.value, 10) || 100 })
              }
              className="font-mono text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label>Retries</Label>
            <Input
              type="number"
              min={0}
              max={10}
              value={d.retries ?? 0}
              onChange={(e) =>
                update({ retries: Number.parseInt(e.target.value, 10) || 0 })
              }
              className="font-mono text-xs"
            />
          </div>
        </div>
        <div className="space-y-1">
          <Label>Saga Compensation Action</Label>
          <Input
            value={d.compensateAction ?? ""}
            onChange={(e) => update({ compensateAction: e.target.value })}
            placeholder="e.g. refundPayment"
            className="font-mono text-xs"
          />
        </div>
        <div className="space-y-1">
          <Label>Compensation Rollback URL (HTTP POST)</Label>
          <Input
            value={d.compensation?.url ?? ""}
            onChange={(e) =>
              update({
                compensation: e.target.value.trim()
                  ? {
                      method: d.compensation?.method ?? "POST",
                      url: e.target.value,
                      bodyTemplate: d.compensation?.bodyTemplate ?? "",
                    }
                  : undefined,
              })
            }
            placeholder="http://localhost:4100/payments/refund"
            className="font-mono text-xs"
          />
        </div>
        <div className="space-y-1">
          <Label>Execution Mode (HTTP)</Label>
          <Select
            value={String(cfg.mode ?? "sync")}
            onChange={(e) => updateCfg({ mode: e.target.value })}
          >
            <option value="sync">Synchronous HTTP</option>
            <option value="async">Async Wait-for-Callback</option>
          </Select>
        </div>
      </>
    );
  };

  const renderCondition = () => {
    const d = node.data as unknown as ConditionNodeData;
    return (
      <>
        <div className="space-y-1">
          <Label>Expression</Label>
          <Textarea
            value={d.expression ?? ""}
            onChange={(e) => update({ expression: e.target.value })}
            placeholder="input.amount > 1000"
            className="font-mono text-xs"
          />
          {fieldErrors.expression && (
            <p className="text-[11px] text-destructive">{fieldErrors.expression}</p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label>True Label</Label>
            <Input
              value={d.trueLabel ?? "true"}
              onChange={(e) => update({ trueLabel: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label>False Label</Label>
            <Input
              value={d.falseLabel ?? "false"}
              onChange={(e) => update({ falseLabel: e.target.value })}
            />
          </div>
        </div>
      </>
    );
  };

  const renderEnd = () => {
    const d = node.data as unknown as EndNodeData;
    return (
      <>
        <div className="space-y-1">
          <Label>Outcome</Label>
          <Select
            value={d.outcome || "success"}
            onChange={(e) => update({ outcome: e.target.value })}
          >
            <option value="success">Success</option>
            <option value="failure">Failure</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Return Mapping (Optional)</Label>
          <Textarea
            value={d.returnMapping ?? ""}
            onChange={(e) => update({ returnMapping: e.target.value })}
            placeholder='{"result": output}'
            className="font-mono text-xs"
          />
        </div>
      </>
    );
  };

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-border bg-card/60">
      <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Inspector
            </h3>
            <Badge variant="outline" className="text-[10px]">
              {node.type}
            </Badge>
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
            {node.id}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => onDelete(node.id)}
          aria-label="Delete node"
          className="text-destructive hover:bg-destructive/15"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        <div className="space-y-1">
          <Label>Label</Label>
          <Input
            value={String((node.data as { label?: string }).label ?? "")}
            onChange={(e) => update({ label: e.target.value })}
          />
          {fieldErrors.label && (
            <p className="text-[11px] text-destructive">{fieldErrors.label}</p>
          )}
        </div>

        {node.type === "start" && renderStart()}
        {node.type === "task" && renderTask()}
        {node.type === "condition" && renderCondition()}
        {node.type === "end" && renderEnd()}
      </div>
    </aside>
  );
}
