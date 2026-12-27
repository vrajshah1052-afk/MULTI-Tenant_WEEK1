import type { RunEventDTO, RunStreamGateway } from "@flowcraft/shared";

/**
 * In-process SSE hub implementing RunStreamGateway (Week 3 replaces/extends with WebSocket).
 * Subscriptions are strictly keyed by `${tenantId}:${runId}` so cross-tenant streams never leak.
 */
export class SseRunStreamHub implements RunStreamGateway {
  private readonly channels = new Map<string, Set<(ev: RunEventDTO) => void>>();

  private key(tenantId: string, runId: string): string {
    return `${tenantId}:${runId}`;
  }

  publish(tenantId: string, runId: string, event: RunEventDTO): void {
    const subs = this.channels.get(this.key(tenantId, runId));
    if (!subs) return;
    for (const cb of subs) {
      try {
        cb(event);
      } catch {
        // Ignore disconnected subscriber errors
      }
    }
  }

  subscribe(
    tenantId: string,
    runId: string,
    onEvent: (event: RunEventDTO) => void
  ): () => void {
    const k = this.key(tenantId, runId);
    let subs = this.channels.get(k);
    if (!subs) {
      subs = new Set();
      this.channels.set(k, subs);
    }
    subs.add(onEvent);
    return () => {
      const curr = this.channels.get(k);
      if (!curr) return;
      curr.delete(onEvent);
      if (curr.size === 0) this.channels.delete(k);
    };
  }

  activeSubscriptionCount(): number {
    let total = 0;
    for (const set of this.channels.values()) total += set.size;
    return total;
  }
}
