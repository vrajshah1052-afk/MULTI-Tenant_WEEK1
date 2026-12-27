import { describe, expect, it } from "vitest";
import { validateWorkflowGraph } from "@flowcraft/shared";
import {
  evaluateConditionSafe,
  resolveTemplateString,
  safeGetPath,
} from "../../src/engine/safeEval.js";
import {
  assertSafeOutboundUrl,
  isBlockedIpAddress,
  SsrfBlockedError,
} from "../../src/engine/ssrfGuard.js";
import { redactHeaders } from "../../src/engine/httpExecutor.js";
import { SafeJsonScriptRunner } from "../../src/engine/scriptRunner.js";

describe("Week 2 Engine Safety Utilities", () => {
  it("evaluates comparison DSL and JSON Logic safely without eval", () => {
    const ctx = {
      input: { amount: 1500, tier: "vip", riskScore: 0.3 },
      steps: { charge: { output: { ok: true } } },
    };
    expect(evaluateConditionSafe("input.amount > 1000 && input.tier === 'vip'", ctx)).toBe(true);
    expect(evaluateConditionSafe("input.amount < 100 || input.riskScore >= 0.8", ctx)).toBe(false);
    expect(evaluateConditionSafe("!steps.charge.output.ok", ctx)).toBe(false);
    expect(
      evaluateConditionSafe('{"and":[{"==":[{"var":"input.tier"},"vip"]},{">":[{"var":"input.amount"},500]}]}', ctx)
    ).toBe(true);
  });

  it("blocks prototype pollution in safeGetPath and template interpolation", () => {
    const ctx = { steps: { charge: { output: { paymentId: "pay_123" } } } };
    expect(resolveTemplateString("Refund {{steps.charge.output.paymentId}}", ctx)).toBe(
      "Refund pay_123"
    );
    expect(safeGetPath(ctx, "__proto__.polluted")).toBeUndefined();
    expect(safeGetPath(ctx, "constructor.prototype")).toBeUndefined();
  });

  it("rejects unsafe identifiers in SafeJsonScriptRunner", async () => {
    const runner = new SafeJsonScriptRunner();
    await expect(
      runner.run("javascript", "process.exit(1)", {})
    ).rejects.toThrow(/Unsafe identifier/);

    const ok = await runner.run("jsonata", '{"total":"{{input.amount}}"}', {
      input: { amount: 42 },
    });
    expect(ok).toEqual({ total: 42 });
  });

  it("blocks SSRF private, loopback, link-local, metadata IPs and non-http schemes", async () => {
    expect(isBlockedIpAddress("127.0.0.1")).toBe(true);
    expect(isBlockedIpAddress("10.0.0.5")).toBe(true);
    expect(isBlockedIpAddress("192.168.1.10")).toBe(true);
    expect(isBlockedIpAddress("169.254.169.254")).toBe(true);
    expect(isBlockedIpAddress("::1")).toBe(true);
    expect(isBlockedIpAddress("8.8.8.8")).toBe(false);

    await expect(assertSafeOutboundUrl("http://127.0.0.1:4100/x")).rejects.toThrow(
      SsrfBlockedError
    );
    await expect(assertSafeOutboundUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow(
      SsrfBlockedError
    );
    await expect(assertSafeOutboundUrl("file:///etc/passwd")).rejects.toThrow(
      SsrfBlockedError
    );
    await expect(
      assertSafeOutboundUrl("http://127.0.0.1:4100/inventory/reserve", { allowPrivate: true })
    ).resolves.toBeInstanceOf(URL);
  });

  it("redacts sensitive headers before persisting or rendering", () => {
    const out = redactHeaders({
      "Content-Type": "application/json",
      Authorization: "Bearer supersecret",
      "X-API-Key": "wf_live_abc",
      "X-Flowcraft-Signature": "sha256=deadbeef",
    });
    expect(out["Content-Type"]).toBe("application/json");
    expect(out.Authorization).toBe("[REDACTED]");
    expect(out["X-API-Key"]).toBe("[REDACTED]");
    expect(out["X-Flowcraft-Signature"]).toBe("[REDACTED]");
  });

  it("emits WARNING (not error) for uncompensated mutating HTTP tasks", () => {
    const res = validateWorkflowGraph({
      nodes: [
        { id: "s", type: "start", position: { x: 0, y: 0 }, data: { label: "S", triggerType: "manual" } },
        {
          id: "t",
          type: "task",
          position: { x: 1, y: 0 },
          data: {
            label: "Charge Card",
            taskKind: "http",
            timeoutMs: 3000,
            retries: 1,
            retryBackoffMs: 100,
            config: { method: "POST", url: "https://example.com/charge", headers: {} },
          },
        },
        { id: "e", type: "end", position: { x: 2, y: 0 }, data: { label: "E", outcome: "success" } },
      ],
      edges: [
        { id: "e1", source: "s", target: "t" },
        { id: "e2", source: "t", target: "e" },
      ],
    });
    expect(res.valid).toBe(true);
    expect(res.warnings.some((w) => w.code === "UNCOMPENSATED_SIDE_EFFECT")).toBe(true);
  });
});
