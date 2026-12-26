import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { History, RotateCcw, Send, X } from "lucide-react";
import type { WorkflowVersionDTO } from "@flowcraft/shared";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/input";
import { formatRelativeTime, truncateHash } from "@/lib/utils";

export function VersionDrawer({
  open,
  onClose,
  versions,
  canPublish,
  publishing,
  onPublish,
  onRestore,
}: {
  open: boolean;
  onClose: () => void;
  versions: WorkflowVersionDTO[];
  canPublish: boolean;
  publishing: boolean;
  onPublish: (notes: string) => void;
  onRestore: (versionNumber: number) => void;
}) {
  const [notes, setNotes] = React.useState("");

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/50 backdrop-blur-xs"
          />
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ duration: 0.2 }}
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-primary" />
                <h2 className="text-sm font-semibold">Versions &amp; Publishing</h2>
              </div>
              <Button variant="ghost" size="icon-sm" onClick={onClose}>
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="border-b border-border p-5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Publish Immutable Snapshot
              </h3>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Release notes (e.g. Added fraud risk condition branch)"
                className="mt-2 min-h-[70px] text-xs"
              />
              <Button
                className="mt-3 w-full"
                disabled={!canPublish || publishing}
                onClick={() => {
                  onPublish(notes || "Published from Flowcraft Studio");
                  setNotes("");
                }}
              >
                <Send className="h-3.5 w-3.5" />
                {publishing
                  ? "Publishing…"
                  : canPublish
                    ? `Publish v${(versions[0]?.versionNumber ?? 0) + 1}`
                    : "Fix validation errors to publish"}
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                History ({versions.length})
              </h3>
              {versions.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                  No published versions yet. Validate and publish your first immutable snapshot.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {versions.map((v, idx) => (
                    <div
                      key={v.id}
                      className="rounded-xl border border-border bg-background/60 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant={idx === 0 ? "success" : "secondary"}>
                            v{v.versionNumber}
                          </Badge>
                          <span className="text-[11px] text-muted-foreground">
                            {formatRelativeTime(v.createdAt)}
                          </span>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onRestore(v.versionNumber)}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Restore
                        </Button>
                      </div>
                      <p className="mt-2 text-xs text-foreground">{v.notes}</p>
                      <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                        <span>{truncateHash(v.hash)}</span>
                        <span>{v.executionGraph.nodes.length} nodes</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
