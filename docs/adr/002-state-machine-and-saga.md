# ADR-002: Declarative State-Machine Engine & Orchestration-Based Saga Pattern

- **Status:** Accepted
- **Date:** 2026-12-27

## Context
Week 2 turns Flowcraft's validated `ExecutionGraph` into an executable, fault-tolerant distributed workflow engine supporting retries, parallel layers, async callbacks, crash recovery, and compensating rollbacks.

## Decisions

### 1. Single Declarative Transition Table (`transitionRun` / `transitionStep`)
Every status mutation flows through `StateMachineEngine` using:
- Declarative transition maps (`RUN_TRANSITIONS`, `STEP_TRANSITIONS`) in `@flowcraft/shared`.
- Atomic compare-and-swap (`findOneAndUpdate({ id, status: expected, version }, { $set, $inc: { version: 1 } })`).
- Monotonically sequenced `run_events` appended inside the **same MongoDB multi-document transaction** (on replica sets).
- Any illegal transition throws `IllegalTransitionError` before touching MongoDB.

### 2. Orchestration vs. Choreography for Sagas
We selected **orchestration-based** Sagas:
- **Central visibility:** One coordinator (`WorkflowExecutor`) owns step order, parallel joins, retry schedules, and reverse-order compensation.
- **No hidden cycles:** Compensating actions live declaratively on each Task node (`compensation: { method, url, bodyTemplate, retryPolicy }`).
- **Advisory validation:** Week 2 emits `UNCOMPENSATED_SIDE_EFFECT` **warnings** (never errors), preserving backward compatibility with Week 1 workflows.

### 3. Guarantees & Idempotency
- **Execution semantics:** At-least-once step execution combined with deterministic `Idempotency-Key` headers (`${tenantId}:${runId}:${nodeId}`) yields **effectively-once side effects** on idempotent partner APIs.
- **Compensation semantics:** Compensations run in strict **reverse completion order** (ties broken by reverse topological order), carry `${stepIdempotencyKey}:compensate`, and retry with exponential backoff + jitter.
- **Exhausted compensation:** Transitions run to `COMPENSATION_FAILED`, sets `requiresManualIntervention: true`, writes an audit log entry, records a `dead_letter_queue` stub (Week 3 DLQ UI), and displays a sticky UI warning banner.

## Mermaid State & Saga Sequence Diagrams

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> RUNNING
  PENDING --> CANCELLED
  RUNNING --> WAITING
  WAITING --> RUNNING
  RUNNING --> COMPLETED
  RUNNING --> FAILED
  RUNNING --> CANCELLED
  FAILED --> COMPENSATING
  COMPENSATING --> COMPENSATED
  COMPENSATING --> COMPENSATION_FAILED
```

```mermaid
sequenceDiagram
  participant API as Flowcraft API
  participant W as Worker (Lease)
  participant INV as Inventory
  participant PAY as Payment
  participant SHP as Shipping

  API->>W: Create Run (PENDING) + wake
  W->>INV: POST /inventory/reserve (Idempotency-Key)
  INV-->>W: 200 reservationId
  W->>PAY: POST /payments/charge
  PAY-->>W: 200 paymentId
  W->>SHP: POST /shipping/create
  SHP-->>W: 503 Timeout (retries exhausted)
  Note over W: Run FAILED → COMPENSATING
  W->>PAY: POST /payments/refund (reverse order #1)
  PAY-->>W: 200 refunded
  W->>INV: POST /inventory/release (reverse order #2)
  INV-->>W: 200 released
  Note over W: Run COMPENSATED
```
