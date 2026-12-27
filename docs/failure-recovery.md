# Failure Recovery Runbooks

## 1. Stuck Run (`RUNNING` with expired lease)
- **Symptom:** Run stays in `RUNNING` past `WORKER_LEASE_MS` (default `15000ms`).
- **Automatic Recovery:** Any healthy worker calls `claimRunLease()` matching `{ status: "RUNNING", "lease.expiresAt": { $lt: now } }`, acquires the lease, skips steps already `SUCCEEDED`, and resumes execution.
- **Manual Check:** Inspect `GET /api/v1/runs/:id` for `lease.workerId` and `lease.expiresAt`.

## 2. Compensation Failure (`COMPENSATION_FAILED`)
- **Symptom:** Sticky rose banner appears in Run Detail UI (`requiresManualIntervention: true`); `audit_logs` records `run.compensation_failed`; `dead_letter_queue` receives an entry.
- **Operator Action:**
  1. Open Run Detail → Step Inspector → inspect failed compensation step error & redacted request headers.
  2. Fix downstream partner outage (or reset fault in Chaos Lab).
  3. Execute manual refund/release via partner console using the recorded `idempotencyKey` (`${stepKey}:compensate`), then close the DLQ item (Week 3 DLQ UI).

## 3. Change-Stream Lag / Disconnect
- **Symptom:** `/api/v1/metrics` shows rising `changeStreamReconnects` or `eventToPending.p95Ms`.
- **Automatic Recovery:** `ChangeStreamManager` reconnects with exponential backoff (`500ms → 10s`) using the last saved resume token in `stream_checkpoints`.
- **Safety Net:** Fallback worker polling continues processing `PENDING` and due `WAITING` runs even while streams reconnect.

## 4. Worker Crash Mid-Execution
- **Guarantee:** Completed steps persisted as `SUCCEEDED` are NEVER re-executed on recovery. Step payloads include `Idempotency-Key` so an in-flight partner call retried after a crash produces an effectively-once result.
