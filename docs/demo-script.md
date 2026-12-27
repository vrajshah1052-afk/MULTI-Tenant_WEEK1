# 3-Minute Mid-Review Demo Script ("Isolation Duel")

> **Pre-demo checklist:** Run `npm run seed`, start `mock-partners` (`:4100`), `api` (`:4000` with `PLATFORM_DEMO_MODE=true`), and `web` (`:5173`). Open `/showcase/duel` and click **Presenter Mode**.

## 0:00 – 0:30 · Setup & Context
- **Say:** "Flowcraft runs the exact same immutable Order Fulfilment Saga across two tenants using opposite isolation modes: `acme-shared` shares a MongoDB database with mandatory `tenantId` query guards, while `globex-dedicated` gets its own physical database `tenant_globex`."
- **Click:** Point to the split-screen badges (`Shared DB • discriminator` vs `Dedicated DB • tenant_globex`).

## 0:30 – 1:15 · Live Saga Execution & Compensation
- **Press `2`** (Payment Fails preset) → **Press `Space`** (Start Duel).
- **Say:** "Watch both tenants reserve inventory, fail payment with HTTP 503, and roll back in exact reverse order — releasing inventory — with purple reverse-flow animation."
- **Click:** Drag the **Sync Scrubber** left and right to replay both sides frame-for-frame.

## 1:15 – 1:55 · Physical Storage Proof & Single Change Stream
- **Say:** "Now look at the Storage X-Ray below: `acme-shared`'s documents sit inside `flowcraft_control` tagged by `tenantId`, while `globex-dedicated`'s documents sit inside `tenant_globex`. Both show **0 foreign documents**, and one client-level change stream watches both namespaces."

## 1:55 – 2:30 · Live Attack Probe (8/8 Blocked)
- **Press `P`** (Attack Probe).
- **Say:** "In both directions, we attempt a cross-tenant read, spoofed step write, cancel, and SSE stream subscribe using the other tenant's real run IDs. All **8/8 attempts are blocked** — by the `GuardedCollection` query guard, dedicated DB boundary, and namespaced SSE channel."

## 2:30 – 3:00 · Benchmark & Verdict
- **Press `B`** (20-duel benchmark).
- **Say:** "Here are measured p50/p95 latencies per mode with an honest engineering trade-off: discriminator scales cheaply to thousands of tenants, while dedicated-db offers physical boundaries for regulated enterprises. And all four Verdict Bar checks are green."
