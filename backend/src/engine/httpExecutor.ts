import crypto from "node:crypto";
import { request as undiciRequest } from "undici";
import { assertSafeOutboundUrl } from "./ssrfGuard.js";

const SECRET_HEADER_RE = /^(authorization|x-api-key|x-auth-token|cookie|set-cookie|x-flowcraft-signature)$/i;

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SECRET_HEADER_RE.test(k) ? "[REDACTED]" : v;
  }
  return out;
}

export function signOutboundPayload(
  body: string,
  timestamp: string,
  secret: string
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${body}`, "utf8")
    .digest("hex");
}

export class StepHttpError extends Error {
  public readonly statusCode: number | null;
  public readonly retryable: boolean;
  public readonly retryAfterMs: number | null;
  public readonly responseBody: unknown;

  constructor(
    message: string,
    opts: {
      statusCode?: number | null;
      retryable: boolean;
      retryAfterMs?: number | null;
      responseBody?: unknown;
    }
  ) {
    super(message);
    this.name = "StepHttpError";
    this.statusCode = opts.statusCode ?? null;
    this.retryable = opts.retryable;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.responseBody = opts.responseBody;
  }
}

export interface ExecuteHttpOptions {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  idempotencyKey: string;
  hmacSecret: string;
  allowPrivate?: boolean;
  allowedHosts?: string[];
  maxResponseBytes?: number;
}

export interface ExecuteHttpResult {
  statusCode: number;
  data: Record<string, unknown>;
  redactedRequestHeaders: Record<string, string>;
  durationMs: number;
}

export async function executeSignedHttpRequest(
  opts: ExecuteHttpOptions
): Promise<ExecuteHttpResult> {
  const started = performance.now();
  const maxBytes = opts.maxResponseBytes ?? 1_048_576; // 1 MB cap

  const safeUrl = await assertSafeOutboundUrl(opts.url, {
    allowPrivate: opts.allowPrivate,
    allowedHosts: opts.allowedHosts,
  });

  const bodyStr = opts.body ?? "";
  const timestamp = new Date().toISOString();
  const signature = signOutboundPayload(bodyStr, timestamp, opts.hmacSecret);

  const reqHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...(opts.headers ?? {}),
    "Idempotency-Key": opts.idempotencyKey,
    "X-Flowcraft-Timestamp": timestamp,
    "X-Flowcraft-Signature": `sha256=${signature}`,
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    try {
      const res = await undiciRequest(safeUrl.toString(), {
        method: opts.method,
        headers: reqHeaders,
        body: opts.method === "GET" || opts.method === "DELETE" ? undefined : bodyStr || undefined,
        headersTimeout: opts.timeoutMs,
        bodyTimeout: opts.timeoutMs,
        signal: controller.signal,
      });

      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of res.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          throw new StepHttpError(`Response exceeded max size of ${maxBytes} bytes`, {
            statusCode: res.statusCode,
            retryable: false,
          });
        }
        chunks.push(buf);
      }

      const text = Buffer.concat(chunks).toString("utf8");
      let parsed: Record<string, unknown> = {};
      if (text.trim().length > 0) {
        try {
          const json = JSON.parse(text);
          parsed =
            typeof json === "object" && json !== null && !Array.isArray(json)
              ? (json as Record<string, unknown>)
              : { value: json };
        } catch {
          parsed = { raw: text.slice(0, 2000) };
        }
      }

      const durationMs = Math.round((performance.now() - started) * 100) / 100;

      if (res.statusCode >= 200 && res.statusCode < 300) {
        return {
          statusCode: res.statusCode,
          data: parsed,
          redactedRequestHeaders: redactHeaders(reqHeaders),
          durationMs,
        };
      }

      const retryAfterRaw = res.headers["retry-after"];
      let retryAfterMs: number | null = null;
      if (typeof retryAfterRaw === "string") {
        const secs = Number(retryAfterRaw);
        if (Number.isFinite(secs) && secs >= 0) retryAfterMs = secs * 1000;
      }

      const retryable = res.statusCode === 429 || res.statusCode >= 500;
      throw new StepHttpError(
        `HTTP ${res.statusCode}: ${String(parsed.error ?? parsed.message ?? text.slice(0, 200))}`,
        {
          statusCode: res.statusCode,
          retryable,
          retryAfterMs,
          responseBody: parsed,
        }
      );
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err instanceof StepHttpError) throw err;
    const isAbort =
      (err as { name?: string })?.name === "AbortError" ||
      (err as { code?: string })?.code === "UND_ERR_HEADERS_TIMEOUT" ||
      (err as { code?: string })?.code === "UND_ERR_BODY_TIMEOUT";
    throw new StepHttpError(
      isAbort
        ? `Request timed out after ${opts.timeoutMs}ms`
        : `Network error: ${err instanceof Error ? err.message : String(err)}`,
      { retryable: true }
    );
  }
}
