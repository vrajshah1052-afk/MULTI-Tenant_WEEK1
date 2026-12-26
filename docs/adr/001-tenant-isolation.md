# ADR-001: Multi-Tenant Data Isolation Strategy in MongoDB

- **Status:** Accepted
- **Date:** 2026-12-26
- **Decision Makers:** Flowcraft Architecture Team

## Context

Flowcraft is a multi-tenant workflow & Saga orchestration engine serving startups (Free tier), growing teams (Pro tier), and regulated enterprises (Enterprise tier). We need strong data isolation between tenants in MongoDB while preserving cost efficiency, operational simplicity, and an upgrade path for compliance-sensitive customers.

## Options Considered

### Option 1: Discriminator Key (`isolationMode: "discriminator"`) — **Default**
All tenants share MongoDB collections (`workflows`, `workflow_versions`, `audit_logs`, `workflow_runs`). Every document carries `tenantId`, every query runs through `GuardedCollection` (which auto-injects `tenantId` and **throws** `TenantIsolationError` on cross-tenant spoofing or unscoped `$lookup`), and compound indexes lead with `{ tenantId: 1, ... }`.

### Option 2: Dedicated Database per Tenant (`isolationMode: "dedicated-db"`)
Each tenant receives a physically separate database `tenant_<id>` managed by `DedicatedDbPoolManager` (LRU cache, configurable `maxConnections`, idle eviction, pool health checks, and graceful shutdown). Collections are still wrapped in `GuardedCollection` for defense-in-depth.

## Comparison Matrix

| Criterion | Discriminator (Shared DB) | Dedicated DB (`tenant_<id>`) |
|---|---|---|
| **Security & Blast Radius** | Logical isolation enforced by `GuardedCollection` + compound indexes + `AsyncLocalStorage` context. A bug bypassing the wrapper could risk leakage. | Physical database boundary plus `GuardedCollection` defense-in-depth. Supports separate backup/restore and retention policies per tenant. |
| **Cost** | Lowest. Single connection pool, shared wiredTiger cache, minimal memory overhead per tenant. | Higher. Extra metadata, indexes, file descriptors, and LRU-managed client pools per active tenant. |
| **Scaling (Tenant Count)** | Scales easily to tens of thousands of tenants on a single replica set / sharded cluster (`{ tenantId: "hashed" }`). | MongoDB namespace/file limits and cache pressure degrade past hundreds–low thousands of active DBs without federation. |
| **Noisy Neighbor** | Shared IOPS/CPU; mitigated by per-tenant sliding-window rate limits and Week 2 queue fairness. | Still shares cluster hardware unless placed on dedicated clusters, though per-DB profiling and throttling are easier. |
| **Schema Migrations** | Single pass over shared collections. Fast and atomic. | Must iterate across all `tenant_*` databases with retry/progress tracking. |
| **Enterprise Compliance** | Usually requires extra audit proof. | Easy tenant-level export, purge (`dropDatabase()`), and regulatory sign-off. |

## Decision

Implement **both** strategies behind the unified `TenantStrategy` interface and default new tenants to **`discriminator`** mode.

### Rationale
1. **Default to `discriminator`** because it keeps cost, connection counts, and migrations predictable for 90%+ of Free and Pro tenants.
2. **Offer `dedicated-db` opt-in** for Enterprise or regulated tenants (e.g., `nexus-bank` in seed data) without changing a single line of route or repository code.
3. **Verify continuously** via the automated cross-tenant leak test suite (`POST /api/v1/tenants/leak-test` and `backend/tests/integration/flowcraft.integration.test.ts`), which asserts read, enumerate, update, delete, filter-spoof, and aggregate isolation in **both** modes.
4. **Zero-downtime migration path:** Switching a tenant from `discriminator` to `dedicated-db` involves dual-writing/backfilling documents into `tenant_<id>`, verifying hash counts, flipping `isolationMode`, and cleaning up old shared documents.
