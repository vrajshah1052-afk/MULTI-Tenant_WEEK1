# 7-Day Conventional Commits Plan (Zaalima Week 2)

| Day | Branch | Commit Messages |
|---|---|---|
| **Day 1** | `feat/w2-replica-set-machines` | `chore(infra): configure mongo single-node replica set rs0 in docker-compose and CI`<br>`feat(shared): bump graphSchemaVersion to 2 and add declarative Run/Step state machines` |
| **Day 2** | `feat/w2-transition-executor` | `feat(engine): add SSRF guard, safe json-logic/DSL evaluator, and signed HTTP executor`<br>`feat(engine): implement transactional StateMachineEngine and WorkflowExecutor` |
| **Day 3** | `feat/w2-worker-retries` | `feat(worker): add lease-based WorkflowWorker with heartbeat, wakeup, and graceful shutdown`<br>`feat(engine): add persisted retry backoff with jitter and durable delay scheduling` |
| **Day 4** | `feat/w2-saga-mock-partners` | `feat(saga): implement reverse-order compensation, async callbacks, and DLQ stub`<br>`feat(services): add mock-partners service with per-tenant chaos controls and presets` |
| **Day 5** | `feat/w2-change-streams-sse` | `feat(streams): add single client-level ChangeStreamManager with resume checkpoints`<br>`feat(api): add /runs, /events, /metrics, /triggers, and tenant-scoped SSE hub` |
| **Day 6** | `feat/w2-ui-and-duel-api` | `feat(ui): build Runs, Run Detail replay DAG, Triggers simulator, Chaos Lab, and State Explorer`<br>`feat(showcase): duel API + storage proof + attack probe + benchmark endpoint` |
| **Day 7** | `feat/w2-duel-ui-tests-docs` | `feat(showcase): isolation duel UI + presenter mode + demo script`<br>`test(w2): add state-machine property tests, saga rollback, resilience, and showcase suites`<br>`docs(w2): add ADR-002, ADR-003, failure-recovery runbooks, and security gating notes` |
