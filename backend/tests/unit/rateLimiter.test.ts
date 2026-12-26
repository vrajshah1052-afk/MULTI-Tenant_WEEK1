import { describe, expect, it } from "vitest";
import { InMemorySlidingWindowStore } from "../../src/security/rateLimiter.js";

describe("InMemorySlidingWindowStore", () => {
  it("allows requests up to limit and blocks once exhausted", () => {
    const store = new InMemorySlidingWindowStore();
    const base = 1_700_000_000_000;

    expect(store.consume("t1", 3, 10_000, base).allowed).toBe(true);
    expect(store.consume("t1", 3, 10_000, base + 100).remaining).toBe(1);
    expect(store.consume("t1", 3, 10_000, base + 200).remaining).toBe(0);

    const blocked = store.consume("t1", 3, 10_000, base + 300);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.resetAtMs).toBe(base + 10_000);
  });

  it("slides the window cleanly as old timestamps expire", () => {
    const store = new InMemorySlidingWindowStore();
    const base = 1_700_000_000_000;

    store.consume("t2", 2, 1_000, base);
    store.consume("t2", 2, 1_000, base + 500);
    expect(store.consume("t2", 2, 1_000, base + 600).allowed).toBe(false);

    // At base + 1001, the very first request expired; 1 slot freed!
    const freed = store.consume("t2", 2, 1_000, base + 1001);
    expect(freed.allowed).toBe(true);
    expect(freed.remaining).toBe(0);
  });

  it("isolates buckets between tenants", () => {
    const store = new InMemorySlidingWindowStore();
    const now = Date.now();
    store.consume("tenant:a", 1, 60_000, now);
    expect(store.consume("tenant:a", 1, 60_000, now).allowed).toBe(false);
    expect(store.consume("tenant:b", 1, 60_000, now).allowed).toBe(true);
  });
});
