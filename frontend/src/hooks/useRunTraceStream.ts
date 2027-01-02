import * as React from "react";
import type { RunEventDTO } from "@flowcraft/shared";
import { API_BASE_URL } from "@/lib/api";
import { buildRunWsUrl, nextReconnectDelayMs } from "@/lib/wsTrace";

export type TraceConnectionMode =
  | "ws-connected"
  | "reconnecting"
  | "sse-fallback"
  | "offline";

const MAX_WS_FAILURES_BEFORE_SSE = 2;
const PING_INTERVAL_MS = 20_000;

/**
 * Week 3 Day 4 (Task 2): Bidirectional WebSocket hook for live node execution tracing.
 * Falls back automatically to SSE (`/api/v1/runs/:id/stream`) after consecutive WS failures,
 * and supports manual reconnection back to WebSocket.
 */
export function useRunTraceStream(opts: {
  runId: string;
  tenantId?: string | null;
  apiKey?: string | null;
  afterSeq?: number;
  onEvent: (event: RunEventDTO) => void;
}) {
  const { runId, tenantId, apiKey, onEvent } = opts;
  const onEventRef = React.useRef(onEvent);
  const afterSeqRef = React.useRef(opts.afterSeq ?? 0);

  React.useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  React.useEffect(() => {
    if ((opts.afterSeq ?? 0) > afterSeqRef.current) {
      afterSeqRef.current = opts.afterSeq ?? 0;
    }
  }, [opts.afterSeq]);

  const [mode, setMode] = React.useState<TraceConnectionMode>("offline");
  const [lastPongAt, setLastPongAt] = React.useState<string | null>(null);
  const [epoch, setEpoch] = React.useState(0);

  const reconnect = React.useCallback(() => {
    setEpoch((e) => e + 1);
  }, []);

  React.useEffect(() => {
    if (!runId || (!tenantId && !apiKey)) {
      setMode("offline");
      return;
    }

    let disposed = false;
    let attempts = 0;
    let ws: WebSocket | null = null;
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let pingTimer: number | null = null;

    const clearTimers = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const startSseFallback = () => {
      if (disposed || es) return;
      setMode("sse-fallback");
      try {
        es = new EventSource(`${API_BASE_URL}/runs/${runId}/stream`);
        es.addEventListener("run_event", (ev) => {
          try {
            const parsed = JSON.parse((ev as MessageEvent).data) as RunEventDTO;
            if (parsed.seq > afterSeqRef.current) {
              afterSeqRef.current = parsed.seq;
            }
            onEventRef.current(parsed);
          } catch {
            // ignore malformed SSE chunk
          }
        });
        es.onerror = () => {
          if (!disposed) setMode("offline");
        };
      } catch {
        if (!disposed) setMode("offline");
      }
    };

    const connectWs = () => {
      if (disposed) return;
      const url = buildRunWsUrl(API_BASE_URL, { tenantId, apiKey });
      let opened = false;

      try {
        ws = new WebSocket(url);
      } catch {
        attempts += 1;
        if (attempts >= MAX_WS_FAILURES_BEFORE_SSE) {
          startSseFallback();
        } else {
          setMode("reconnecting");
          retryTimer = window.setTimeout(connectWs, nextReconnectDelayMs(attempts));
        }
        return;
      }

      ws.onmessage = (msgEvent) => {
        try {
          const frame = JSON.parse(String(msgEvent.data)) as {
            type: string;
            runId?: string;
            event?: RunEventDTO;
            timestamp?: string;
          };

          if (frame.type === "connected") {
            opened = true;
            attempts = 0;
            setMode("ws-connected");
            ws?.send(
              JSON.stringify({
                type: "subscribe",
                runId,
                afterSeq: afterSeqRef.current,
              })
            );
            pingTimer = window.setInterval(() => {
              if (ws?.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "ping" }));
              }
            }, PING_INTERVAL_MS);
          } else if (frame.type === "run_event" && frame.event) {
            if (frame.event.seq > afterSeqRef.current) {
              afterSeqRef.current = frame.event.seq;
            }
            onEventRef.current(frame.event);
          } else if (frame.type === "pong" && frame.timestamp) {
            setLastPongAt(frame.timestamp);
          }
        } catch {
          // ignore malformed WS frame
        }
      };

      ws.onerror = () => {
        // onclose handles retry / SSE fallback transition
      };

      ws.onclose = () => {
        clearTimers();
        if (disposed) return;
        if (!opened) {
          attempts += 1;
        } else {
          attempts = 1;
        }
        if (attempts >= MAX_WS_FAILURES_BEFORE_SSE) {
          startSseFallback();
          return;
        }
        setMode("reconnecting");
        retryTimer = window.setTimeout(connectWs, nextReconnectDelayMs(attempts - 1));
      };
    };

    connectWs();

    return () => {
      disposed = true;
      clearTimers();
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "unsubscribe", runId }));
          }
        } catch {
          // ignore close errors
        }
        ws.close();
      }
      es?.close();
    };
  }, [runId, tenantId, apiKey, epoch]);

  return { mode, lastPongAt, reconnect };
}
