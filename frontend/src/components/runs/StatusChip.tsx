import {
  Activity,
  Ban,
  CheckCircle2,
  Clock,
  FastForward,
  Loader2,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type { RunStatus, StepStatus } from "@flowcraft/shared";
import { cn } from "@/lib/utils";

type AnyStatus = RunStatus | StepStatus | string;

const CONFIG: Record<
  string,
  {
    label: string;
    className: string;
    icon: typeof Clock;
    pulse?: boolean;
    spin?: boolean;
    dashed?: boolean;
  }
> = {
  PENDING: {
    label: "Pending",
    className: "border-slate-500/30 bg-slate-500/10 text-slate-400",
    icon: Clock,
  },
  SCHEDULED: {
    label: "Scheduled",
    className: "border-sky-500/30 bg-sky-500/10 text-sky-400",
    icon: Clock,
  },
  RUNNING: {
    label: "Running",
    className: "border-blue-500/40 bg-blue-500/15 text-blue-400",
    icon: Activity,
    pulse: true,
  },
  WAITING: {
    label: "Waiting",
    className: "border-indigo-500/30 bg-indigo-500/15 text-indigo-300",
    icon: PauseCircle,
  },
  COMPLETED: {
    label: "Completed",
    className: "border-emerald-500/35 bg-emerald-500/15 text-emerald-400",
    icon: CheckCircle2,
  },
  SUCCEEDED: {
    label: "Succeeded",
    className: "border-emerald-500/35 bg-emerald-500/15 text-emerald-400",
    icon: CheckCircle2,
  },
  FAILED: {
    label: "Failed",
    className: "border-red-500/40 bg-red-500/15 text-red-400",
    icon: XCircle,
  },
  RETRYING: {
    label: "Retrying",
    className: "border-amber-500/40 bg-amber-500/15 text-amber-400",
    icon: RefreshCw,
    spin: true,
  },
  COMPENSATING: {
    label: "Compensating",
    className: "border-purple-500/40 bg-purple-500/15 text-purple-300",
    icon: Loader2,
    spin: true,
  },
  COMPENSATED: {
    label: "Compensated",
    className: "border-purple-500/40 bg-purple-500/20 text-purple-300",
    icon: RotateCcw,
  },
  COMPENSATION_FAILED: {
    label: "Comp. Failed",
    className: "border-rose-500/50 bg-rose-500/20 text-rose-300",
    icon: ShieldAlert,
    pulse: true,
  },
  SKIPPED: {
    label: "Skipped",
    className: "border-muted-foreground/40 bg-muted/40 text-muted-foreground",
    icon: FastForward,
    dashed: true,
  },
  CANCELLED: {
    label: "Cancelled",
    className: "border-zinc-500/40 bg-zinc-500/15 text-zinc-400",
    icon: Ban,
  },
};

export function StatusChip({
  status,
  countdownMs,
  className,
}: {
  status: AnyStatus;
  countdownMs?: number | null;
  className?: string;
}) {
  const cfg = CONFIG[status] ?? {
    label: status,
    className: "border-border bg-muted text-muted-foreground",
    icon: Clock,
  };
  const Icon = cfg.icon;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
        cfg.dashed && "border-dashed",
        cfg.className,
        cfg.pulse && "motion-safe:animate-pulse",
        className
      )}
    >
      <Icon
        className={cn("h-3 w-3 shrink-0", cfg.spin && "motion-safe:animate-spin")}
        aria-hidden="true"
      />
      <span>{cfg.label}</span>
      {status === "RETRYING" && countdownMs !== undefined && countdownMs !== null && countdownMs > 0 && (
        <span className="font-mono text-[10px] opacity-80">
          {Math.ceil(countdownMs / 1000)}s
        </span>
      )}
    </span>
  );
}
