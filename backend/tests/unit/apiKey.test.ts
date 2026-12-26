import { describe, expect, it } from "vitest";
import {
  generateApiKey,
  hashApiKey,
  isApiKeyActive,
  parseApiKey,
  verifyApiKeyHash,
} from "../../src/security/apiKey.js";

const SECRET = "unit-test-hmac-secret-at-least-32-chars";

describe("API Key Security", () => {
  it("generates wf_live_<8hex>_<64hex> keys and stores only HMAC hash", () => {
    const gen = generateApiKey(SECRET);
    expect(gen.plaintextKey).toMatch(/^wf_live_[a-f0-9]{8}_[a-f0-9]{64}$/);
    expect(gen.prefix).toHaveLength(8);
    expect(gen.last4).toHaveLength(4);
    expect(gen.keyHash).not.toContain(gen.plaintextKey);
    expect(gen.keyHash).toBe(hashApiKey(gen.plaintextKey, SECRET));
  });

  it("parses valid keys and rejects malformed strings", () => {
    const gen = generateApiKey(SECRET);
    const parsed = parseApiKey(gen.plaintextKey);
    expect(parsed).not.toBeNull();
    expect(parsed!.prefix).toBe(gen.prefix);
    expect(parseApiKey("wf_test_short")).toBeNull();
    expect(parseApiKey("")).toBeNull();
  });

  it("verifies using timing-safe HMAC comparison", () => {
    const gen = generateApiKey(SECRET);
    expect(verifyApiKeyHash(gen.plaintextKey, gen.keyHash, SECRET)).toBe(true);
    expect(verifyApiKeyHash(gen.plaintextKey, gen.keyHash, "wrong-secret-0123456789")).toBe(false);
    const tampered = gen.plaintextKey.slice(0, -1) + (gen.plaintextKey.endsWith("0") ? "1" : "0");
    expect(verifyApiKeyHash(tampered, gen.keyHash, SECRET)).toBe(false);
  });

  it("respects revoked, expired, and rotation grace windows", () => {
    const now = new Date("2026-12-26T12:00:00.000Z");
    expect(isApiKeyActive({ status: "active", expiresAt: null, graceUntil: null }, now).valid).toBe(true);
    expect(isApiKeyActive({ status: "revoked", expiresAt: null, graceUntil: null }, now).valid).toBe(false);
    expect(
      isApiKeyActive({ status: "active", expiresAt: "2026-12-25T00:00:00.000Z", graceUntil: null }, now).valid
    ).toBe(false);
    expect(
      isApiKeyActive({ status: "rotating", expiresAt: null, graceUntil: "2026-12-27T00:00:00.000Z" }, now).valid
    ).toBe(true);
    expect(
      isApiKeyActive({ status: "rotating", expiresAt: null, graceUntil: "2026-12-26T11:59:59.000Z" }, now).valid
    ).toBe(false);
  });
});
