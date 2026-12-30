import { Worker } from "node:worker_threads";

export type SandboxErrorCode =
  | "SANDBOX_TIMEOUT"
  | "SANDBOX_MEMORY_LIMIT"
  | "SANDBOX_OUTPUT_TOO_LARGE"
  | "SANDBOX_INVALID_SCRIPT"
  | "SANDBOX_RUNTIME_ERROR";

export class SandboxError extends Error {
  public readonly code: SandboxErrorCode;
  public readonly durationMs: number;

  constructor(code: SandboxErrorCode, message: string, durationMs = 0) {
    super(message);
    this.name = "SandboxError";
    this.code = code;
    this.durationMs = durationMs;
  }
}

export interface WorkerSandboxOptions {
  timeoutMs?: number;
  maxOldGenerationSizeMb?: number;
  maxOutputBytes?: number;
}

export interface SandboxExecutionResult {
  output: Record<string, unknown>;
  durationMs: number;
  engine: "worker-thread-vm";
}

const DEFAULT_TIMEOUT_MS = 250;
const DEFAULT_MAX_HEAP_MB = 32;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_SCRIPT_CHARS = 16_000;

/**
 * Defense-in-depth static screening before launching a Worker Thread.
 * Note: real isolation comes from the separate V8 isolate/Worker heap limits,
 * null-prototype vm context with codeGeneration disabled, and hard termination timeout.
 */
const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bprocess\b/, reason: 'access to "process" is forbidden' },
  { pattern: /\brequire\b/, reason: 'access to "require" is forbidden' },
  { pattern: /\bimport\s*\(/, reason: "dynamic import() is forbidden" },
  { pattern: /\bexport\b/, reason: "module exports are forbidden" },
  { pattern: /\beval\b/, reason: 'access to "eval" is forbidden' },
  { pattern: /\bFunction\b/, reason: 'access to "Function" is forbidden' },
  { pattern: /\bglobalThis\b/, reason: 'access to "globalThis" is forbidden' },
  { pattern: /\bfetch\b/, reason: 'access to "fetch" is forbidden' },
  { pattern: /\bBuffer\b/, reason: 'access to "Buffer" is forbidden' },
  { pattern: /\b__proto__\b/, reason: 'access to "__proto__" is forbidden' },
  { pattern: /\bconstructor\b/, reason: 'access to "constructor" is forbidden' },
  { pattern: /\bprototype\b/, reason: 'access to "prototype" is forbidden' },
];

/**
 * Self-contained worker bootstrap (CommonJS eval string) so execution works identically
 * under tsx, Vitest, and compiled ESM dist/ without fragile worker path resolution.
 */
const WORKER_BOOTSTRAP = `
"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const vm = require("node:vm");

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

try {
  const { script, contextData, timeoutMs } = workerData;
  const safeContextData = deepFreeze(JSON.parse(contextData));

  const sandbox = Object.create(null);
  sandbox.input = safeContextData.input ?? {};
  sandbox.steps = safeContextData.steps ?? {};
  sandbox.context = safeContextData;
  sandbox.Math = Math;
  sandbox.JSON = JSON;
  sandbox.Date = Date;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.String = String;
  sandbox.Number = Number;
  sandbox.Boolean = Boolean;
  sandbox.RegExp = RegExp;

  const vmContext = vm.createContext(sandbox, {
    name: "flowcraft-user-transform",
    codeGeneration: { strings: false, wasm: false },
  });

  const wrapped = '"use strict"; (function() { ' + script + ' })()';
  const vmScript = new vm.Script(wrapped, { filename: "user-transform.js" });
  const rawResult = vmScript.runInContext(vmContext, {
    timeout: timeoutMs,
    breakOnSigint: true,
  });

  const serialized = JSON.stringify(rawResult === undefined ? null : rawResult);
  if (serialized === undefined) {
    parentPort.postMessage({ ok: true, json: "null" });
  } else {
    parentPort.postMessage({ ok: true, json: serialized });
  }
} catch (err) {
  const name = err && err.name ? String(err.name) : "Error";
  const message = err && err.message ? String(err.message) : String(err);
  const code =
    err && err.code === "ERR_SCRIPT_EXECUTION_TIMEOUT"
      ? "SANDBOX_TIMEOUT"
      : "SANDBOX_RUNTIME_ERROR";
  parentPort.postMessage({ ok: false, code, error: name + ": " + message });
}
`;

export function validateSandboxScript(script: string): void {
  const trimmed = script.trim();
  if (!trimmed) {
    throw new SandboxError("SANDBOX_INVALID_SCRIPT", "Transform script cannot be empty.");
  }
  if (trimmed.length > MAX_SCRIPT_CHARS) {
    throw new SandboxError(
      "SANDBOX_INVALID_SCRIPT",
      `Transform script exceeds maximum length (${MAX_SCRIPT_CHARS} characters).`
    );
  }
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      throw new SandboxError(
        "SANDBOX_INVALID_SCRIPT",
        `Script rejected: ${rule.reason}.`
      );
    }
  }
}

/**
 * Week 3 Day 1 (Task 1): Isolated Node.js Worker Thread sandbox for user-defined
 * transformation scripts with heap limits, vm codeGeneration lockdown, and hard timeout.
 */
export class WorkerThreadSandbox {
  private readonly timeoutMs: number;
  private readonly maxOldGenerationSizeMb: number;
  private readonly maxOutputBytes: number;

  constructor(options: WorkerSandboxOptions = {}) {
    this.timeoutMs = Math.max(25, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 5_000));
    this.maxOldGenerationSizeMb = Math.max(
      8,
      Math.min(options.maxOldGenerationSizeMb ?? DEFAULT_MAX_HEAP_MB, 128)
    );
    this.maxOutputBytes = Math.max(
      256,
      Math.min(options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES, 1_048_576)
    );
  }

  async execute(
    script: string,
    context: Record<string, unknown> = {}
  ): Promise<SandboxExecutionResult> {
    validateSandboxScript(script);

    const started = performance.now();
    const contextData = JSON.stringify(context ?? {});

    return new Promise<SandboxExecutionResult>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        fn();
      };

      const worker = new Worker(WORKER_BOOTSTRAP, {
        eval: true,
        workerData: {
          script: script.trim(),
          contextData,
          timeoutMs: this.timeoutMs,
        },
        resourceLimits: {
          maxOldGenerationSizeMb: this.maxOldGenerationSizeMb,
          maxYoungGenerationSizeMb: 8,
          stackSizeMb: 4,
        },
      });

      const killTimer = setTimeout(() => {
        void worker.terminate();
        const durationMs = Math.round((performance.now() - started) * 100) / 100;
        finish(() =>
          reject(
            new SandboxError(
              "SANDBOX_TIMEOUT",
              `Script execution timed out after ${this.timeoutMs}ms.`,
              durationMs
            )
          )
        );
      }, this.timeoutMs + 100);
      killTimer.unref();

      worker.once(
        "message",
        (msg: { ok: boolean; json?: string; code?: SandboxErrorCode; error?: string }) => {
          const durationMs = Math.round((performance.now() - started) * 100) / 100;
          void worker.terminate();

          if (!msg.ok) {
            finish(() =>
              reject(
                new SandboxError(
                  msg.code ?? "SANDBOX_RUNTIME_ERROR",
                  msg.error ?? "Script execution failed.",
                  durationMs
                )
              )
            );
            return;
          }

          const json = msg.json ?? "null";
          const byteLen = Buffer.byteLength(json, "utf8");
          if (byteLen > this.maxOutputBytes) {
            finish(() =>
              reject(
                new SandboxError(
                  "SANDBOX_OUTPUT_TOO_LARGE",
                  `Script output (${byteLen} bytes) exceeds limit (${this.maxOutputBytes} bytes).`,
                  durationMs
                )
              )
            );
            return;
          }

          try {
            const parsed = JSON.parse(json) as unknown;
            const output =
              parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : { result: parsed };
            finish(() =>
              resolve({ output, durationMs, engine: "worker-thread-vm" })
            );
          } catch (err) {
            finish(() =>
              reject(
                new SandboxError(
                  "SANDBOX_RUNTIME_ERROR",
                  `Failed to deserialize script output: ${err instanceof Error ? err.message : String(err)}`,
                  durationMs
                )
              )
            );
          }
        }
      );

      worker.once("error", (err) => {
        const durationMs = Math.round((performance.now() - started) * 100) / 100;
        const msg = err.message ?? String(err);
        const isOom = /heap|out of memory|allocation failed/i.test(msg);
        finish(() =>
          reject(
            new SandboxError(
              isOom ? "SANDBOX_MEMORY_LIMIT" : "SANDBOX_RUNTIME_ERROR",
              msg,
              durationMs
            )
          )
        );
      });

      worker.once("exit", (exitCode) => {
        if (settled) return;
        const durationMs = Math.round((performance.now() - started) * 100) / 100;
        finish(() =>
          reject(
            new SandboxError(
              exitCode === 134 ? "SANDBOX_MEMORY_LIMIT" : "SANDBOX_RUNTIME_ERROR",
              `Sandbox worker exited unexpectedly with code ${exitCode}.`,
              durationMs
            )
          )
        );
      });
    });
  }
}
