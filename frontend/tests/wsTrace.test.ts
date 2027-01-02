import { describe, expect, it } from "vitest";
import type { RunEventDTO } from "@flowcraft/shared";
import {
  buildRunWsUrl,
  mergeRunEvents,
  nextReconnectDelayMs,
} from "../src/lib/wsTrace";

function makeEvent(seq: number, message = `ev-${seq}`): RunEventDTO {
  return {
    id: `rev_${seq}`,
    tenantId: "tnt_1",
    runId: "run_1",
    seq,
    entity: "step",
    nodeId: "n1",
    fromStatus: "PENDING",
    toStatus: "RUNNING",
    type: "step.running",
    message,
    payload: {},
    timestamp: "2027-01-02T00:00:00.000Z",
  };
}

describe("Week 3 Day 4: WebSocket trace client helpers", () => {
  it("converts http/https API URLs to ws/wss and prioritizes apiKey over tenantId", () => {
    expect(
      buildRunWsUrl("http://localhost:4000/api/v1", { tenantId: "acme-shared" })
    ).toBe("ws://localhost:4000/ws/runs?tenantId=acme-shared");

    expect(
      buildRunWsUrl("https://api.flowcraft.io/api/v1", {
        tenantId: "acme-shared",
        apiKey: "wf_live_abcd1234_secret",
      })
    ).toBe("wss://api.flowcraft.io/ws/runs?apiKey=wf_live_abcd1234_secret");
  });

  it("merges, deduplicates by seq, and sorts events ascending", () => {
    const initial = [makeEvent(1), makeEvent(3)];
    const merged = mergeRunEvents(initial, [makeEvent(3, "dup"), makeEvent(2), makeEvent(4)]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(merged.find((e) => e.seq === 3)?.message).toBe("ev-3");

    // Returns same reference when nothing new arrived
    expect(mergeRunEvents(merged, makeEvent(2))).toBe(merged);
  });

  it("caps exponential reconnect backoff at 8000ms", () => {
    expect(nextReconnectDelayMs(0)).toBe(1000);
    expect(nextReconnectDelayMs(1)).toBe(2000);
    expect(nextReconnectDelayMs(2)).toBe(4000);
    expect(nextReconnectDelayMs(3)).toBe(8000);
    expect(nextReconnectDelayMs(10)).toBe(8000);
  });
});
