# ADR-003: MongoDB Change Streams vs. Polling for Reactive Triggers & Live UI

- **Status:** Accepted
- **Date:** 2026-12-27

## Context
Workflows must react promptly to domain events (`trigger_events`), wake idle workers on new runs (`workflow_runs`), and push live step transitions to the Replay UI (`run_events`).

## Options Considered
1. **Pure polling** (`setInterval` querying MongoDB per tenant every 500ms) — simple, no replica set needed, but causes wasted IOPS across hundreds of idle tenants and adds tail latency.
2. **MongoDB Client-Level Change Streams** (`client.watch()` with `$match` spanning `flowcraft_control` AND `tenant_*` DBs) — single oplog cursor serving **both** discriminator and dedicated-db tenants with sub-50ms wakeup!

## Decision
Use **single client-level Change Streams** with persistent resume tokens in `stream_checkpoints`, lease-based failover, reconnect backoff, and `invalidate` handling — paired with a lightweight fallback poll loop (and direct dispatch fallback when running against a standalone dev MongoDB without `rs0`).

### Trade-Offs
- **Replica set required:** Docker Compose and CI run MongoDB as single-node replica set `rs0` (`--replSet rs0`).
- **Resume tokens:** Persisted after every processed `trigger_events` insert so watcher restarts resume cleanly without dropping or duplicating runs (idempotency unique index `{ tenantId, workflowId, trigger.eventId }` acts as safety net).
- **SSE Bridge (Week 3 Hook):** Stream #3 feeds `SseRunStreamHub` implementing `RunStreamGateway` — swap in WebSockets in Week 3 with zero route changes.
