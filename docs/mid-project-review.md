# Week 1 + Week 2 → Mid-Project Review Checklist

| Review Criterion | Status | Evidence in Repository |
|---|---|---|
| Multi-tenant data isolation (Discriminator + Dedicated DB) | ✅ Complete | `backend/src/db/tenantStrategy.ts`, `guardedCollection.ts`, `dedicatedPool.ts`, `docs/adr/001-tenant-isolation.md` |
| Automated cross-tenant leak tests (both modes, Week 1 + Week 2 collections) | ✅ Complete | `backend/src/services/leakTestRunner.ts`, `POST /api/v1/tenants/leak-test`, `flowcraft.integration.test.ts`, `week2.integration.test.ts` |
| Dynamic tenant routing (API key → header → subdomain) & API keys + rate limits | ✅ Complete | `tenantContext.ts`, `apiKey.ts`, `rateLimiter.ts`, `auditRepo.ts` |
| Visual DAG canvas outputting validated `ExecutionGraph` JSON (now executable end-to-end) | ✅ Complete | `shared/src/validator.ts`, `WorkflowEditorPage.tsx`, `RunLauncherModal.tsx` |
| Declarative Run & Step state machines with atomic transactions | ✅ Complete | `shared/src/execution.ts`, `backend/src/engine/stateMachine.ts`, `tests/unit/stateMachine.test.ts` |
| Lease-based distributed worker, retries w/ backoff+jitter, durable delays, cancel API | ✅ Complete | `backend/src/engine/worker.ts`, `executor.ts`, `workerMain.ts` |
| Saga coordinator with reverse-order compensation & manual-intervention banner | ✅ Complete | `executor.ts`, `orderSagaTemplate.ts`, `mockPartners.ts`, `RunDetailPage.tsx` |
| Client-level Change Streams (shared + `tenant_*` DBs) + resume tokens + SSE hub | ✅ Complete | `changeStreamManager.ts`, `sseHub.ts`, `routes/events.ts`, `TriggersPage.tsx` |
| Isolation Duel Showcase (side-by-side, Storage X-Ray, 8/8 Attack Probe, Recharts benchmark, Presenter Mode) | ✅ Complete | `routes/showcase.ts`, `IsolationDuelPage.tsx`, `docs/demo-script.md`, `showcase.integration.test.ts` |
| Week 3 Hooks ready | ✅ Ready | `ScriptRunner` interface (`scriptRunner.ts`), `dead_letter_queue` collection stub, `RunStreamGateway` interface (`sseHub.ts`), persisted `retryPolicy` fields |
| ADRs, Mermaid diagrams, Runbooks & CI | ✅ Complete | `docs/adr/001..003`, `docs/failure-recovery.md`, `docs/demo-script.md`, `.github/workflows/ci.yml`, `docker-compose.yml` |
