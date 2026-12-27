import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  computeBackoffDelayMs,
  IllegalTransitionError,
  isLegalRunTransition,
  isLegalStepTransition,
  RUN_STATUSES,
  RUN_TRANSITIONS,
  STEP_STATUSES,
  STEP_TRANSITIONS,
  TERMINAL_RUN_STATUSES,
  TERMINAL_STEP_STATUSES,
} from "@flowcraft/shared";

describe("State Machines: Exhaustive & Property Tests", () => {
  it("validates EVERY pair of (from, to) in RUN_TRANSITIONS", () => {
    for (const from of RUN_STATUSES) {
      const allowed = new Set(RUN_TRANSITIONS[from]);
      for (const to of RUN_STATUSES) {
        expect(isLegalRunTransition(from, to)).toBe(allowed.has(to));
        if (TERMINAL_RUN_STATUSES.has(from)) {
          expect(isLegalRunTransition(from, to)).toBe(false);
        }
      }
    }
  });

  it("validates EVERY pair of (from, to) in STEP_TRANSITIONS", () => {
    for (const from of STEP_STATUSES) {
      const allowed = new Set(STEP_TRANSITIONS[from]);
      for (const to of STEP_STATUSES) {
        expect(isLegalStepTransition(from, to)).toBe(allowed.has(to));
        if (TERMINAL_STEP_STATUSES.has(from)) {
          expect(isLegalStepTransition(from, to)).toBe(false);
        }
      }
    }
  });

  it("constructs IllegalTransitionError with exact metadata", () => {
    const err = new IllegalTransitionError("run", "run_1", "COMPLETED", "RUNNING");
    expect(err.machine).toBe("run");
    expect(err.from).toBe("COMPLETED");
    expect(err.to).toBe("RUNNING");
    expect(err.message).toContain("COMPLETED → RUNNING");
  });

  it("satisfies property invariant: no terminal state has outgoing transitions", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...Array.from(TERMINAL_RUN_STATUSES)),
        fc.constantFrom(...RUN_STATUSES),
        (term, target) => isLegalRunTransition(term, target) === false
      )
    );
  });

  it("satisfies property invariant: backoff delays stay bounded with jitter", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 50, max: 1000 }),
        fc.integer({ min: 1000, max: 20_000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (attempt, baseDelayMs, maxDelayMs, rnd) => {
          const delay = computeBackoffDelayMs(
            attempt,
            { baseDelayMs, maxDelayMs, factor: 2, jitter: true },
            () => rnd
          );
          return delay >= Math.floor(baseDelayMs * 0.5) && delay <= maxDelayMs;
        }
      )
    );
  });
});
