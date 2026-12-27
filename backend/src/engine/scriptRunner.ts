import jsonLogic from "json-logic-js";
import { resolveTemplateObject } from "./safeEval.js";

/**
 * Week 3 Hook: ScriptRunner interface.
 * Week 2 ships SafeJsonScriptRunner (zero eval/Function).
 * Week 3 swaps in an isolated-vm / Worker Threads sandbox behind this exact contract.
 */
export interface ScriptRunner {
  readonly engine: string;
  run(
    language: "javascript" | "jsonata" | "json-logic",
    expression: string,
    context: Record<string, unknown>
  ): Promise<Record<string, unknown>>;
}

export class SafeJsonScriptRunner implements ScriptRunner {
  public readonly engine = "safe-json-mapper";

  async run(
    language: "javascript" | "jsonata" | "json-logic",
    expression: string,
    context: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const trimmed = expression.trim();
    if (!trimmed) return {};

    // Reject obviously unsafe code tokens when not using JSON templates
    if (/\b(eval|Function|process|require|import|globalThis|fetch)\b/.test(trimmed)) {
      throw new Error(
        "Unsafe identifier rejected by SafeJsonScriptRunner (full JS sandbox arrives in Week 3)."
      );
    }

    const parsed = JSON.parse(trimmed);
    if (language === "json-logic") {
      const result = jsonLogic.apply(parsed, context);
      return typeof result === "object" && result !== null && !Array.isArray(result)
        ? (result as Record<string, unknown>)
        : { result };
    }

    const resolved = resolveTemplateObject(parsed, context);
    return typeof resolved === "object" && resolved !== null && !Array.isArray(resolved)
      ? (resolved as Record<string, unknown>)
      : { result: resolved };
  }
}
