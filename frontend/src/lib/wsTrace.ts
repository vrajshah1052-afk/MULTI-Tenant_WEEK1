import type { RunEventDTO } from "@flowcraft/shared";

/**
 * Pure helpers for Week 3 Day 4 live WebSocket execution tracing.
 * Kept framework-free for straightforward unit testing.
 */

export function buildRunWsUrl(
  apiBaseUrl: string,
  auth: { tenantId?: string | null; apiKey?: string | null }
): string {
  const base = apiBaseUrl.trim();
  const parsed = new URL(
    base,
    typeof window !== "undefined" ? window.location.origin : "http://localhost:4000"
  );
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = "/ws/runs";
  parsed.search = "";

  if (auth.apiKey?.trim()) {
    parsed.searchParams.set("apiKey", auth.apiKey.trim());
  } else if (auth.tenantId?.trim()) {
    parsed.searchParams.set("tenantId", auth.tenantId.trim());
  }
  return parsed.toString();
}

export function mergeRunEvents(
  existing: RunEventDTO[],
  incoming: RunEventDTO | RunEventDTO[]
): RunEventDTO[] {
  const list = Array.isArray(incoming) ? incoming : [incoming];
  if (list.length === 0) return existing;

  const bySeq = new Map<number, RunEventDTO>();
  for (const ev of existing) bySeq.set(ev.seq, ev);
  let changed = false;
  for (const ev of list) {
    if (!bySeq.has(ev.seq)) {
      bySeq.set(ev.seq, ev);
      changed = true;
    }
  }
  if (!changed) return existing;
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

export function nextReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(1000 * Math.pow(2, safeAttempt), 8000);
}
