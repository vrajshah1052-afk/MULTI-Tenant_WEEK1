import { describe, expect, it } from "vitest";
import {
  SandboxError,
  validateSandboxScript,
  WorkerThreadSandbox,
} from "../../src/engine/sandbox/workerSandbox.js";
import { SandboxedScriptRunner } from "../../src/engine/sandbox/sandboxedScriptRunner.js";

describe("Week 3 Day 1: Worker Thread Sandbox", () => {
  it("executes safe JS transform scripts reading input and steps", async () => {
    const sandbox = new WorkerThreadSandbox({ timeoutMs: 250 });
    const res = await sandbox.execute(
      `
        const tax = Math.round(input.amount * 0.18 * 100) / 100;
        return {
          orderId: input.orderId,
          paymentId: steps.charge.output.paymentId,
          totalWithTax: input.amount + tax,
        };
      `,
      {
        input: { orderId: "ORD-77", amount: 100 },
        steps: { charge: { output: { paymentId: "pay_77" } } },
      }
    );

    expect(res.engine).toBe("worker-thread-vm");
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
    expect(res.output).toEqual({
      orderId: "ORD-77",
      paymentId: "pay_77",
      totalWithTax: 118,
    });
  });

  it("wraps primitive return values in { result }", async () => {
    const sandbox = new WorkerThreadSandbox();
    const res = await sandbox.execute("return input.a + input.b;", {
      input: { a: 19, b: 23 },
    });
    expect(res.output).toEqual({ result: 42 });
  });

  it("terminates synchronous infinite loops with SANDBOX_TIMEOUT", async () => {
    const sandbox = new WorkerThreadSandbox({ timeoutMs: 120 });
    await expect(
      sandbox.execute("while (true) {}", {})
    ).rejects.toMatchObject({
      name: "SandboxError",
      code: "SANDBOX_TIMEOUT",
    });
  });

  it("blocks dangerous globals and prototype-escape tokens", async () => {
    const blocked = [
      "return process.env;",
      "return require('fs').readFileSync('/etc/passwd');",
      "return eval('1+1');",
      "return new Function('return 1')();",
      "return globalThis;",
      "return fetch('https://example.com');",
      "return ({}).__proto__;",
      "return ({}).constructor;",
      "return import('node:fs');",
    ];
    for (const script of blocked) {
      expect(() => validateSandboxScript(script)).toThrow(SandboxError);
    }
  });

  it("enforces maxOutputBytes cap on large returned payloads", async () => {
    const sandbox = new WorkerThreadSandbox({ maxOutputBytes: 512 });
    await expect(
      sandbox.execute("return { blob: 'x'.repeat(2000) };", {})
    ).rejects.toMatchObject({
      name: "SandboxError",
      code: "SANDBOX_OUTPUT_TOO_LARGE",
    });
  });

  it("prevents mutating frozen input context", async () => {
    const sandbox = new WorkerThreadSandbox();
    await expect(
      sandbox.execute("input.amount = 9999; return { amount: input.amount };", {
        input: { amount: 50 },
      })
    ).rejects.toMatchObject({
      name: "SandboxError",
      code: "SANDBOX_RUNTIME_ERROR",
    });
  });

  it("terminates heap-exhausting scripts cleanly without crashing host process", async () => {
    const sandbox = new WorkerThreadSandbox({
      timeoutMs: 1500,
      maxOldGenerationSizeMb: 16,
    });
    await expect(
      sandbox.execute(
        "const chunks = []; while (true) { chunks.push('a'.repeat(1024 * 256)); }",
        {}
      )
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SandboxError &&
        (err.code === "SANDBOX_MEMORY_LIMIT" || err.code === "SANDBOX_TIMEOUT")
    );
  });

  it("integrates behind Week 2 ScriptRunner contract", async () => {
    const runner = new SandboxedScriptRunner({ timeoutMs: 250 });
    const jsOut = await runner.run(
      "javascript",
      "return { doubled: input.n * 2 };",
      { input: { n: 21 } }
    );
    expect(jsOut).toEqual({ doubled: 42 });

    const logicOut = await runner.run(
      "json-logic",
      '{"+":[{"var":"input.n"},10]}',
      { input: { n: 5 } }
    );
    expect(logicOut).toEqual({ result: 15 });
  });
});
