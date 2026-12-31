import * as React from "react";
import { useMutation } from "@tanstack/react-query";
import { Play, ShieldCheck, XCircle } from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label, Textarea } from "@/components/ui/input";

export function TransformSandboxConsole({
  language,
  expression,
}: {
  language: "javascript" | "jsonata" | "json-logic";
  expression: string;
}) {
  const [sampleInput, setSampleInput] = React.useState(
    '{\n  "orderId": "ORD-101",\n  "amount": 100\n}'
  );
  const [inputErr, setInputErr] = React.useState<string | null>(null);
  const [lastResult, setLastResult] = React.useState<{
    ok: boolean;
    engine?: string;
    durationMs?: number;
    code?: string;
    payload: string;
  } | null>(null);

  const runMutation = useMutation({
    mutationFn: (parsedInput: Record<string, unknown>) =>
      api.sandbox.execute({
        language,
        expression,
        context: { input: parsedInput, steps: {} },
      }),
    onSuccess: (res) => {
      setLastResult({
        ok: true,
        engine: res.engine,
        durationMs: res.durationMs,
        payload: JSON.stringify(res.output, null, 2),
      });
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setLastResult({
          ok: false,
          code: err.code,
          payload: err.message,
        });
      } else {
        setLastResult({
          ok: false,
          code: "ERROR",
          payload: err instanceof Error ? err.message : "Execution failed",
        });
      }
    },
  });

  const handleTest = () => {
    try {
      const parsed = JSON.parse(sampleInput || "{}") as Record<string, unknown>;
      setInputErr(null);
      runMutation.mutate(parsed);
    } catch {
      setInputErr("Sample input must be valid JSON.");
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
          Sandbox Dry Run
        </span>
        <Badge variant="outline" className="font-mono text-[9px]">
          {language === "javascript" ? "worker-thread" : language}
        </Badge>
      </div>

      <div className="space-y-1">
        <Label className="text-[10px] text-muted-foreground">
          Sample input (JSON)
        </Label>
        <Textarea
          value={sampleInput}
          onChange={(e) => setSampleInput(e.target.value)}
          className="min-h-[68px] font-mono text-[11px]"
        />
        {inputErr && <p className="text-[10px] text-destructive">{inputErr}</p>}
      </div>

      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="w-full"
        disabled={!expression.trim() || runMutation.isPending}
        onClick={handleTest}
      >
        <Play className="h-3 w-3" />
        {runMutation.isPending ? "Running in Sandbox…" : "Test Script"}
      </Button>

      {lastResult && (
        <div
          className={`space-y-1 rounded-lg border p-2 text-[10px] ${
            lastResult.ok
              ? "border-emerald-500/40 bg-emerald-500/10"
              : "border-destructive/40 bg-destructive/10"
          }`}
        >
          <div className="flex items-center justify-between gap-2 font-mono">
            {lastResult.ok ? (
              <span className="text-emerald-400">
                OK · {lastResult.durationMs}ms
              </span>
            ) : (
              <span className="flex items-center gap-1 text-destructive">
                <XCircle className="h-3 w-3" />
                {lastResult.code}
              </span>
            )}
            {lastResult.engine && (
              <span className="text-muted-foreground">{lastResult.engine}</span>
            )}
          </div>
          <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] text-foreground">
            {lastResult.payload}
          </pre>
        </div>
      )}
    </div>
  );
}
