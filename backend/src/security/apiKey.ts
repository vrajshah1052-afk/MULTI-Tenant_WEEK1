import crypto from "node:crypto";

export const API_KEY_PREFIX_TAG = "wf_live_";
const API_KEY_REGEX = /^wf_live_([a-f0-9]{8})_([a-f0-9]{64})$/;

export interface GeneratedApiKey {
  plaintextKey: string;
  prefix: string;
  last4: string;
  keyHash: string;
}

/**
 * Generates an API key in format: wf_live_<8char-prefix>_<32-byte-secret-hex>
 * Uses crypto.randomBytes for cryptographically strong entropy.
 */
export function generateApiKey(hmacSecret: string): GeneratedApiKey {
  const prefix = crypto.randomBytes(4).toString("hex"); // 8 hex chars
  const secretHex = crypto.randomBytes(32).toString("hex"); // 64 hex chars (32 bytes)
  const plaintextKey = `${API_KEY_PREFIX_TAG}${prefix}_${secretHex}`;
  const last4 = secretHex.slice(-4);
  const keyHash = hashApiKey(plaintextKey, hmacSecret);
  return { plaintextKey, prefix, last4, keyHash };
}

/**
 * Computes HMAC-SHA256 digest of the full API key.
 * Plaintext keys are never persisted.
 */
export function hashApiKey(plaintextKey: string, hmacSecret: string): string {
  return crypto
    .createHmac("sha256", hmacSecret)
    .update(plaintextKey, "utf8")
    .digest("hex");
}

/**
 * Parses and validates format of an incoming API key, extracting its 8-char prefix.
 */
export function parseApiKey(
  raw: string
): { prefix: string; fullKey: string } | null {
  const trimmed = raw.trim();
  const match = API_KEY_REGEX.exec(trimmed);
  if (!match) return null;
  return { prefix: match[1], fullKey: trimmed };
}

/**
 * Constant-time comparison using crypto.timingSafeEqual to prevent timing side-channels.
 */
export function verifyApiKeyHash(
  plaintextKey: string,
  expectedHashHex: string,
  hmacSecret: string
): boolean {
  const computedHex = hashApiKey(plaintextKey, hmacSecret);
  const a = Buffer.from(computedHex, "hex");
  const b = Buffer.from(expectedHashHex, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Determines if a key document is currently valid for authentication,
 * respecting revocation, expiry, and rotation grace window.
 */
export function isApiKeyActive(
  record: {
    status: "active" | "rotating" | "revoked" | "expired";
    expiresAt: string | null;
    graceUntil: string | null;
  },
  now: Date = new Date()
): { valid: boolean; reason?: string } {
  if (record.status === "revoked") {
    return { valid: false, reason: "API key has been revoked" };
  }
  if (record.status === "expired") {
    return { valid: false, reason: "API key has expired" };
  }
  if (record.expiresAt && new Date(record.expiresAt).getTime() <= now.getTime()) {
    return { valid: false, reason: "API key has expired" };
  }
  if (record.status === "rotating") {
    if (!record.graceUntil || new Date(record.graceUntil).getTime() <= now.getTime()) {
      return { valid: false, reason: "API key rotation grace window has ended" };
    }
  }
  return { valid: true };
}
