import { Bell, Clock, Code2, Flag, GitBranch, Globe, Play } from "lucide-react";
import type { FlowNodeType, TaskKind } from "@flowcraft/shared";
import { PALETTE_ITEMS } from "./nodeTemplates";
import { cn } from "@/lib/utils";

function iconFor(type: FlowNodeType, kind?: TaskKind) {
  if (type === "start") return Play;
  if (type === "condition") return GitBranch;
  if (type === "end") return Flag;
  if (kind === "transform") return Code2;
  if (kind === "delay") return Clock;
  if (kind === "notify") return Bell;
  return Globe;
}

export function NodePalette({
  onQuickAdd,
}: {
  onQuickAdd: (type: FlowNodeType, taskKind?: TaskKind) => void;
}) {
  const onDragStart = (
    e: React.DragEvent,
    type: FlowNodeType,
    taskKind?: TaskKind
  ) => {
    e.dataTransfer.setData(
      "application/flowcraft-node",
      JSON.stringify({ type, taskKind })
    );
    e.dataTransfer.effectAllowed = "move";
  };

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-card/60">
      <div className="border-b border-border px-3.5 py-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Node Palette
        </h3>
        <p className="mt-0.5 text-[10px] text-muted-foreground">
          Drag onto canvas or click to add
        </p>
      </div>
      <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
        {PALETTE_ITEMS.map((item) => {
          const Icon = iconFor(item.type, item.taskKind);
          return (
            <button
              key={item.key}
              type="button"
              draggable
              onDragStart={(e) => onDragStart(e, item.type, item.taskKind)}
              onClick={() => onQuickAdd(item.type, item.taskKind)}
              className="group flex w-full cursor-grab items-start gap-2.5 rounded-xl border border-border/70 bg-background/70 p-2.5 text-left transition-all hover:border-primary/40 hover:bg-accent/50 active:cursor-grabbing"
            >
              <div
                className={cn(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                  item.accent
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">
                  {item.title}
                </div>
                <div className="line-clamp-1 text-[10px] text-muted-foreground">
                  {item.subtitle}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
