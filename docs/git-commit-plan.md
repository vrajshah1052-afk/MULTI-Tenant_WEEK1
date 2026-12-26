# 7-Day Conventional Commits Plan (Zaalima Week 1)

Use short-lived feature branches merged into `develop` (or `main` via PR after CI passes):

| Day | Branch | Commit Messages |
|---|---|---|
| **Day 1** | `feat/monorepo-scaffold` | `chore(scaffold): initialize npm workspaces monorepo for shared, backend, and frontend`<br>`chore(devops): add docker-compose for mongo, redis, api, and web with .env.example`<br>`ci(github): add workflow for lint, typecheck, test, and build` |
| **Day 2** | `feat/tenant-isolation` | `feat(db): implement TenantStrategy interface with discriminator and dedicated-db modes`<br>`feat(db): add GuardedCollection query guard throwing on cross-tenant escapes`<br>`feat(db): add LRU DedicatedDbPoolManager with idle eviction and health checks`<br>`docs(adr): add ADR-001 comparing discriminator vs dedicated-db isolation` |
| **Day 3** | `feat/tenant-routing-apikeys` | `feat(security): add HMAC-SHA256 API key generator and timingSafeEqual verifier`<br>`feat(middleware): implement tenantContext resolver with AsyncLocalStorage`<br>`feat(api): add API key CRUD, rotation grace window, scopes, and revocation routes`<br>`feat(audit): add tenant-scoped audit_logs repository and query endpoint` |
| **Day 4** | `feat/rate-limiter` | `feat(security): implement Redis sliding-window rate limiter with in-memory fallback`<br>`feat(middleware): add per-tenant and per-key rate-limit headers and 429 Retry-After`<br>`feat(api): expose rate-limit playground ping, status, and reset endpoints` |
| **Day 5** | `feat/dag-canvas-core` | `feat(ui): create dark-first design system, collapsible shell, tenant switcher, and cmdk`<br>`feat(editor): build Start, Task, Condition, and End React Flow nodes and animated edges`<br>`feat(editor): add node palette, inspector forms, dagre auto-layout, undo/redo, and JSON I/O` |
| **Day 6** | `feat/dag-validator-versioning` | `feat(shared): implement DFS+Kahn DAG validator, pure-TS SHA-256 hash, and Week 2 enums`<br>`feat(api): enforce server-side 422 validation, immutable version publishing, and restore`<br>`feat(editor): wire live validation panel, red cycle highlight, and debounced autosave` |
| **Day 7** | `feat/polish-tests-docs` | `feat(ui): add Tenants leak-test runner, API Keys reveal-once modal, and Rate-Limit Lab`<br>`test(backend): add unit and Supertest integration suites including cross-tenant leak tests`<br>`chore(seed): add demo seed script with 3 tenants, valid/invalid workflows, and API keys`<br>`docs: finalize README, Mermaid architecture diagrams, curl API reference, and review map` |
