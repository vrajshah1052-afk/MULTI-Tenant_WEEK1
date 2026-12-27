import dns from "node:dns/promises";
import ipaddr from "ipaddr.js";

const BLOCKED_RANGES = new Set([
  "unspecified",
  "broadcast",
  "multicast",
  "linkLocal",
  "loopback",
  "carrierGradeNat",
  "private",
  "uniqueLocal",
  "reserved",
  "ipv4Mapped",
  "rfc6145",
  "rfc6052",
  "6to4",
  "teredo",
  "benchmarking",
  "amt",
  "deprecated6to4",
  "as112v6",
]);

export function isBlockedIpAddress(ip: string): boolean {
  try {
    let parsed = ipaddr.parse(ip);
    if (parsed.kind() === "ipv6" && (parsed as ipaddr.IPv6).isIPv4MappedAddress()) {
      parsed = (parsed as ipaddr.IPv6).toIPv4Address();
    }
    const range = parsed.range();
    return BLOCKED_RANGES.has(range);
  } catch {
    return true;
  }
}

export class SsrfBlockedError extends Error {
  constructor(url: string, reason: string) {
    super(`SSRF guard blocked outbound URL "${url}": ${reason}`);
    this.name = "SsrfBlockedError";
  }
}

/**
 * Guards outbound HTTP requests against SSRF attacks targeting private, loopback,
 * link-local, or cloud metadata (169.254.169.254) addresses.
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: {
    allowPrivate?: boolean;
    allowedHosts?: string[];
    resolveDns?: boolean;
  } = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(rawUrl, "invalid URL syntax");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError(rawUrl, `disallowed scheme "${parsed.protocol}"`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (options.allowedHosts?.some((h) => h.toLowerCase() === hostname)) {
    return parsed;
  }

  if (options.allowPrivate) {
    return parsed;
  }

  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".internal")) {
    throw new SsrfBlockedError(rawUrl, `blocked internal hostname "${hostname}"`);
  }

  if (ipaddr.isValid(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new SsrfBlockedError(rawUrl, `blocked IP range for "${hostname}"`);
    }
    return parsed;
  }

  if (options.resolveDns !== false) {
    try {
      const addresses = await dns.lookup(hostname, { all: true });
      for (const entry of addresses) {
        if (isBlockedIpAddress(entry.address)) {
          throw new SsrfBlockedError(
            rawUrl,
            `hostname "${hostname}" resolved to blocked IP ${entry.address}`
          );
        }
      }
    } catch (err) {
      if (err instanceof SsrfBlockedError) throw err;
      throw new SsrfBlockedError(
        rawUrl,
        `DNS resolution failed for "${hostname}"`
      );
    }
  }

  return parsed;
}
