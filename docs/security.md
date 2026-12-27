# Security Notes

1. **API Key Storage & Verification**
   - Keys follow `wf_live_<8-char-hex-prefix>_<32-byte-hex-secret>` generated via `crypto.randomBytes`.
   - Plaintext keys are returned **exactly once** at creation/rotation and never stored.
   - MongoDB persists only `prefix`, `last4`, and `HMAC-SHA256(key, API_KEY_HMAC_SECRET)`.
   - Verification compares digests with `crypto.timingSafeEqual` to eliminate timing side-channels.
   - Keys support least-privilege `scopes`, expiry timestamps, zero-downtime rotation grace windows, and immediate revocation.

2. **Multi-Tenant Query Isolation**
   - Every tenant-scoped collection is wrapped in `GuardedCollection`.
   - Auto-injects `tenantId` on `find`, `findOne`, `insertOne`, `insertMany`, `updateOne`, `updateMany`, `findOneAndUpdate`, `deleteOne`, `deleteMany`, `countDocuments`, and `aggregate` (prepends `$match: { tenantId }`).
   - Throws `TenantIsolationError` if a caller supplies a mismatched `tenantId`, operator on `tenantId`, logical operator referencing `tenantId`, `$set/$unset/$rename` mutating `tenantId`, or an unscoped `$lookup`.
   - `AsyncLocalStorage` binds `req.tenant` and `req.tenantDb` per request.

3. **HTTP Hardening & Logging**
   - `helmet` security headers and explicit `cors` origin allow-list.
   - `pino` structured JSON logs redact `Authorization`, `X-API-Key`, `plaintextKey`, and `keyHash`.
   - Central error handler returns a uniform schema without leaking stack traces.
   - `X-Request-Id` correlates logs, errors, and audit records per request.

4. **Production Checklist**
   - Replace `API_KEY_HMAC_SECRET` with a 64-byte CSPRNG secret stored in a secrets manager.
   - Set `ALLOW_HEADER_TENANT_FALLBACK=false` in production so only API keys or verified subdomains resolve tenant context.
   - Run MongoDB and Redis inside a private VPC with TLS and authentication enabled.
   - Add user authentication (OIDC/JWT) in front of control-plane `/api/v1/tenants` routes before external deployment.

5. **Week 2 Execution & Showcase Hardening**
   - **SSRF Guard (`ssrfGuard.ts`):** Blocks loopback, RFC1918 private ranges, link-local, multicast, cloud metadata (`169.254.169.254`), and non-HTTP(S) schemes using `ipaddr.js` + DNS resolution. Set `ALLOW_PRIVATE_HTTP_TARGETS=false` in production.
   - **Outbound HMAC Signing:** Every outbound HTTP call includes `X-Flowcraft-Timestamp`, `X-Flowcraft-Signature: sha256=...`, and `Idempotency-Key`. Sensitive headers (`Authorization`, `X-API-Key`, `X-Flowcraft-Signature`, `Cookie`) are redacted before persistence or UI display.
   - **Safe Condition & Transform Evaluation:** Zero `eval()` or `new Function()`. Uses `json-logic-js` plus a tiny recursive-descent comparison parser with prototype-chain traversal blocked (`__proto__`, `constructor`, `prototype`). `ScriptRunner` interface is ready for Week 3 `isolated-vm` / Worker Threads.
   - **Showcase Gating:** `/api/v1/showcase/*` returns **404** unless `PLATFORM_DEMO_MODE=true` (off by default) and **403** unless `X-Platform-Admin-Token` matches `PLATFORM_ADMIN_TOKEN` via `crypto.timingSafeEqual`. Routes operate exclusively on the two seeded demo tenants (`acme-shared`, `globex-dedicated`) through each tenant's own `TenantStrategy`.

