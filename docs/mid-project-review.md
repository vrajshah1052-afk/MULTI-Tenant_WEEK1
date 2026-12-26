# Week 1 → Mid-Project Review Checklist

| Review Criterion | Status | Evidence in Repository |
|---|---|---|
| Multi-tenant data isolation (Discriminator + Dedicated DB) | ✅ Complete | `backend/src/db/tenantStrategy.ts`, `guardedCollection.ts`, `dedicatedPool.ts`, `docs/adr/001-tenant-isolation.md` |
| Automated cross-tenant leak tests (both modes) | ✅ Complete | `backend/src/services/leakTestRunner.ts`, `POST /api/v1/tenants/leak-test`, `backend/tests/integration/flowcraft.integration.test.ts` |
| Dynamic tenant routing (API key → header → subdomain) | ✅ Complete | `backend/src/middleware/tenantContext.ts` + `AsyncLocalStorage` (`context.ts`) |
| API key lifecycle (HMAC-SHA256, timingSafeEqual, rotation grace, revoke, scopes) | ✅ Complete | `backend/src/security/apiKey.ts`, `apiKeyRepo.ts`, `routes/apiKeys.ts`, `ApiKeysPage.tsx` |
| Rate limiting (Redis sliding window + in-memory fallback, plan tiers, 429 + Retry-After) | ✅ Complete | `backend/src/security/rateLimiter.ts`, `middleware/rateLimit.ts`, `PlaygroundPage.tsx` |
| Visual DAG canvas (Start/Task/Condition/End, drag-drop, undo/redo 50, copy/paste, dagre, import/export) | ✅ Complete | `frontend/src/pages/WorkflowEditorPage.tsx`, `components/editor/*` |
| Live & server-side DAG validation (DFS+Kahn cycles, branches, handles, orphans, Zod config, 422) | ✅ Complete | `shared/src/validator.ts`, `ValidationPanel.tsx`, `routes/workflows.ts` |
| Deterministic `ExecutionGraph` JSON with SHA-256 hash | ✅ Complete | `shared/src/hash.ts`, `shared/src/validator.ts` |
| Workflow versioning (draft, publish, immutable history, restore, debounced autosave) | ✅ Complete | `workflowRepo.ts`, `VersionDrawer.tsx`, `WorkflowEditorPage.tsx` |
| Week 2 Saga orchestration hooks | ✅ Ready | `shared/src/execution.ts` (`ExecutionState`, `StepState`, `SagaCompensationPolicy`, `WorkflowRunStub`), `workflow_runs` Mongo indexes, `GET /api/v1/workflows/:id/runs` stub, `compensateAction` field on Task nodes |
| Docker Compose, `.env.example`, GitHub Actions CI | ✅ Complete | `docker-compose.yml`, `.env.example`, `.github/workflows/ci.yml` |
