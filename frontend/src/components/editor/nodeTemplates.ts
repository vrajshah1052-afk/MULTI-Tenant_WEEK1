import type { FlowNodeData, FlowNodeType, TaskKind } from "@flowcraft/shared";

export interface PaletteItem {
  key: string;
  type: FlowNodeType;
  taskKind?: TaskKind;
  title: string;
  subtitle: string;
  accent: string;
}

export const PALETTE_ITEMS: PaletteItem[] = [
  {
    key: "start",
    type: "start",
    title: "Start",
    subtitle: "Entry trigger (manual, webhook, schedule)",
    accent: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10",
  },
  {
    key: "task-http",
    type: "task",
    taskKind: "http",
    title: "HTTP / Webhook",
    subtitle: "Call external REST endpoint",
    accent: "text-blue-500 border-blue-500/30 bg-blue-500/10",
  },
  {
    key: "task-transform",
    type: "task",
    taskKind: "transform",
    title: "Transform Script",
    subtitle: "Map payload with JSONata or JS",
    accent: "text-blue-500 border-blue-500/30 bg-blue-500/10",
  },
  {
    key: "task-delay",
    type: "task",
    taskKind: "delay",
    title: "Delay",
    subtitle: "Durable timer / sleep step",
    accent: "text-blue-500 border-blue-500/30 bg-blue-500/10",
  },
  {
    key: "task-notify",
    type: "task",
    taskKind: "notify",
    title: "Notify",
    subtitle: "Send Slack, Email, or webhook alert",
    accent: "text-blue-500 border-blue-500/30 bg-blue-500/10",
  },
  {
    key: "condition",
    type: "condition",
    title: "Condition",
    subtitle: "Branch on true / false expression",
    accent: "text-amber-500 border-amber-500/30 bg-amber-500/10",
  },
  {
    key: "end",
    type: "end",
    title: "End",
    subtitle: "Terminal outcome (success/fail/cancel)",
    accent: "text-red-500 border-red-500/30 bg-red-500/10",
  },
];

export function createDefaultNodeData(
  type: FlowNodeType,
  taskKind?: TaskKind
): FlowNodeData {
  if (type === "start") {
    return {
      label: "Start Trigger",
      triggerType: "webhook",
      webhookPath: "/hooks/trigger",
    };
  }
  if (type === "condition") {
    return {
      label: "Evaluate Condition",
      expression: "input.status === 'approved'",
      trueLabel: "True",
      falseLabel: "False",
    };
  }
  if (type === "end") {
    return {
      label: "Complete",
      outcome: "success",
    };
  }
  const kind = taskKind ?? "http";
  if (kind === "transform") {
    return {
      label: "Transform Data",
      taskKind: "transform",
      timeoutMs: 3000,
      retries: 0,
      retryBackoffMs: 0,
      config: { language: "jsonata", expression: "{ \"ok\": true, \"data\": input }" },
    };
  }
  if (kind === "delay") {
    return {
      label: "Wait 5s",
      taskKind: "delay",
      timeoutMs: 10000,
      retries: 0,
      retryBackoffMs: 0,
      config: { durationMs: 5000, unit: "s" },
    };
  }
  if (kind === "notify") {
    return {
      label: "Send Alert",
      taskKind: "notify",
      timeoutMs: 5000,
      retries: 2,
      retryBackoffMs: 500,
      config: {
        channel: "slack",
        recipient: "#ops-alerts",
        template: "Workflow step completed for {{input.id}}",
      },
    };
  }
  return {
    label: "HTTP Request",
    taskKind: "http",
    timeoutMs: 8000,
    retries: 3,
    retryBackoffMs: 500,
    config: {
      method: "POST",
      url: "https://api.example.com/webhook",
      headers: { "Content-Type": "application/json" },
    },
  };
}
