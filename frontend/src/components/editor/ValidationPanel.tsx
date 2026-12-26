import { AlertTriangle, CheckCircle2, Hash, Layers, XCircle } from "lucide-react";
import type { ValidationIssue, ValidationResult } from "@flowcraft/shared";
import { Badge } from "@/components/ui/badge";
import { cn, truncateHash } from "@/lib/utils";

export function ValidationPanel({
  validation,
  onFocusIssue,
}: {
  validation: ValidationResult;
  onFocusIssue: (issue: ValidationIssue) => void;
}) {
  return (
    <div className="flex h-44 flex-col border-t border-border bg-card/80 backdrop-blur-sm">
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <div className="flex items-center gap-2.5">
          {validation.valid ? (
            <Badge variant="success">
              <CheckCircle2 className="h-3 w-3" /> Valid DAG
            </Badge>
          ) : (
            <Badge variant="destructive">
              <XCircle className="h-3 w-3" /> {validation.errors.length} Error
              {validation.errors.length === 1 ? "" : "s"}
            </Badge>
          )}
          {validation.warnings.length > 0 && (
            <Badge variant="warning">
              <AlertTriangle className="h-3 w-3" /> {validation.warnings.length} Warning
              {validation.warnings.length === 1 ? "" : "s"}
            </Badge>
          )}
          <span className="hidden text-[11px] text-muted-foreground sm:inline">
            {validation.stats.nodeCount} nodes · {validation.stats.edgeCount} edges ·{" "}
            depth {validation.stats.maxDepth}
          </span>
        </div>

        {validation.executionGraph && (
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span className="hidden items-center gap-1 md:flex">
              <Layers className="h-3 w-3" />
              {validation.executionGraph.parallelLayers.length} parallel layers
            </span>
            <span
              className="flex items-center gap-1 font-mono"
              title={validation.executionGraph.hash}
            >
              <Hash className="h-3 w-3 text-primary" />
              {truncateHash(validation.executionGraph.hash)}
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-2">
        {validation.issues.length === 0 ? (
          <div className="flex h-full flex-col justify-center gap-1">
            <p className="text-xs font-medium text-emerald-500">
              Ready to publish — no structural or config issues detected.
            </p>
            {validation.executionGraph && (
              <p className="font-mono text-[11px] text-muted-foreground">
                Topo order: {validation.executionGraph.topologicalOrder.join(" → ")}
              </p>
            )}
          </div>
        ) : (
          <ul className="space-y-1.5">
            {validation.issues.map((issue) => (
              <li key={issue.id}>
                <button
                  type="button"
                  onClick={() => onFocusIssue(issue)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                    issue.severity === "error"
                      ? "border-destructive/30 bg-destructive/5"
                      : "border-amber-500/30 bg-amber-500/5"
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {issue.severity === "error" ? (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    )}
                    <span className="truncate">{issue.message}</span>
                  </div>
                  <Badge variant="outline" className="shrink-0 font-mono text-[9px]">
                    {issue.code}
                  </Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
