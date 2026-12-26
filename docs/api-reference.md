# Flowcraft API Reference

Base URL: `http://localhost:4000/api/v1`

All tenant-scoped endpoints resolve the tenant in strict priority order:
1. API key (`X-API-Key: wf_live_...` or `Authorization: Bearer wf_live_...`)
2. `X-Tenant-Id: <tenant-id-or-slug>` header
3. Host subdomain (`<slug>.flowcraft.local`)

## Health & Diagnostics

```bash
curl -s http://localhost:4000/api/v1/health | jq
curl -s http://localhost:4000/api/v1/tenants/diagnostics | jq
```

## Tenants & Isolation

```bash
# List tenants
curl -s http://localhost:4000/api/v1/tenants | jq

# Create dedicated-db tenant
curl -s -X POST http://localhost:4000/api/v1/tenants \
  -H "Content-Type: application/json" \
  -d '{"slug":"helio","name":"Helio Health","isolationMode":"dedicated-db","planTier":"enterprise"}' | jq

# Switch isolation strategy
curl -s -X PATCH http://localhost:4000/api/v1/tenants/helio \
  -H "Content-Type: application/json" \
  -d '{"isolationMode":"discriminator"}' | jq

# Run automated cross-tenant leak test suite (both modes)
curl -s -X POST http://localhost:4000/api/v1/tenants/leak-test | jq
```

## API Keys

```bash
# Create API key (plaintextKey is returned ONCE)
curl -s -X POST http://localhost:4000/api/v1/api-keys \
  -H "X-Tenant-Id: acme" \
  -H "Content-Type: application/json" \
  -d '{"name":"CI Bot","scopes":["workflows:read","workflows:write"],"expiresInDays":90}' | jq

# Rotate with 24h grace window
curl -s -X POST http://localhost:4000/api/v1/api-keys/<KEY_ID>/rotate \
  -H "X-Tenant-Id: acme" \
  -H "Content-Type: application/json" \
  -d '{"graceWindowSeconds":86400}' | jq

# Revoke immediately
curl -s -X POST http://localhost:4000/api/v1/api-keys/<KEY_ID>/revoke \
  -H "X-Tenant-Id: acme" | jq
```

## Workflows & Versioning

```bash
# List workflows (using API key)
curl -s http://localhost:4000/api/v1/workflows \
  -H "X-API-Key: wf_live_xxxxxxxx_..." | jq

# Create workflow
curl -s -X POST http://localhost:4000/api/v1/workflows \
  -H "X-Tenant-Id: acme" \
  -H "Content-Type: application/json" \
  -d '{"name":"Refund Saga","description":"Handles refunds with rollback"}' | jq

# Publish immutable snapshot (returns 422 if graph is invalid)
curl -i -X POST http://localhost:4000/api/v1/workflows/<WF_ID>/publish \
  -H "X-Tenant-Id: acme" \
  -H "Content-Type: application/json" \
  -d '{"notes":"Initial production release"}'

# Version history & restore
curl -s http://localhost:4000/api/v1/workflows/<WF_ID>/versions -H "X-Tenant-Id: acme" | jq
curl -s -X POST http://localhost:4000/api/v1/workflows/<WF_ID>/versions/1/restore -H "X-Tenant-Id: acme" | jq
```

## Rate-Limit Playground

```bash
curl -i http://localhost:4000/api/v1/playground/ping -H "X-Tenant-Id: orbit-labs"
```

Response headers include:
- `X-RateLimit-Limit`
- `X-RateLimit-Remaining`
- `X-RateLimit-Reset`
- `X-RateLimit-Scope` (`tenant` | `key`)
- `X-RateLimit-Store` (`redis` | `memory`)
- `Retry-After` (on `429 Too Many Requests`)
