import { SafeJsonScriptRunner, type ScriptRunner } from "../scriptRunner.js";
import {
  WorkerThreadSandbox,
  type WorkerSandboxOptions,
} from "./workerSandbox.js";

/**
 * Week 3 Day 1: ScriptRunner implementation backed by Node.js Worker Threads for
 * JavaScript transforms while keeping jsonata / json-logic on SafeJsonScriptRunner.
 */
export class SandboxedScriptRunner implements ScriptRunner {
  public readonly engine = "worker-thread-sandbox";
  private readonly sandbox: WorkerThreadSandbox;
  private readonly fallback = new SafeJsonScriptRunner();

  constructor(options: WorkerSandboxOptions = {}) {
    this.sandbox = new WorkerThreadSandbox(options);
  }

  async run(
    language: "javascript" | "jsonata" | "json-logic",
    expression: string,
    context: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (language === "javascript") {
      const res = await this.sandbox.execute(expression, context);
      return res.output;
    }
    return this.fallback.run(language, expression, context);
  }
}
