# Flowcraft Architecture

## High-Level System Diagram

```mermaid
flowchart LR
  subgraph Client["Frontend (React 18 + Vite)"]
    UI["App Shell / Tenant Switcher / Cmd+K"]
    CANVAS["DAG Studio (@xyflow/react + dagre)"]
    VAL_FE["Shared Validator (@flowcraft/shared)"]
    CANVAS --> VAL_FE
  end

  subgraph Edge["Express API Middleware Pipeline"]
    RID["requestId + pino logger"]
    TC["tenantContext\n(API Key → X-Tenant-Id → Subdomain)"]
    ALS["AsyncLocalStorage\nTenantContext"]
    RL["Sliding-Window Rate Limiter"]
    RID --> TC --> ALS --> RL
  end

  subgraph Data["Persistence & Caching"]
    CTRL[("MongoDB Control DB\ntenants, api_keys")]
    DISC[("Shared Tenant Collections\nGuardedCollection (tenantId)")]
    DED[("Dedicated DB Pool (LRU)\ntenant_<id>")]
    REDIS[("Redis Sorted Sets\n+ In-Memory Fallback")]
  end

  UI --> RID
  CANVAS --> RID
  TC --> CTRL
  RL --> REDIS
  ALS --> DISC
  ALS --> DED
```

## Tenant Resolution Sequence

```mermaid
sequenceDiagram
  participant C as Client
  participant M as tenantContext
  participant K as ApiKeyRepo
  participant T as TenantRepo
  participant S as TenantStrategy
  participant H as Route Handler

  C->>M: Request (X-API-Key / X-Tenant-Id / Host)
  alt API Key present
    M->>K: findRecordsByPrefix(prefix)
    K-->>M: Candidate hashed records
    M->>M: HMAC-SHA256 + crypto.timingSafeEqual
    M->>T: findByIdOrSlug(key.tenantId)
  else X-Tenant-Id header
    M->>T: findByIdOrSlug(header)
  else Subdomain host
    M->>T: findByIdOrSlug(subdomain)
  end
  T-->>M: TenantDTO (active)
  M->>S: forTenant(tenant).getDb()
  S-->>M: Scoped DB Handle
  M->>H: runWithTenantContext(ctx, next)
```

## DAG Compilation Pipeline

```mermaid
flowchart TD
  G["Raw React Flow Graph\n(nodes, edges)"] --> S1["1. Structural Rules\n(1 Start, ≥1 End, unique IDs)"]
  S1 --> S2["2. Handle & Branch Rules\n(Start in=0, End out=0, Condition true+false)"]
  S2 --> S3["3. Cycle Detection\n(DFS exact path + Kahn topo check)"]
  S3 --> S4["4. Reachability & Orphans\n(BFS from Start + Dead-end check)"]
  S4 --> S5["5. Per-Node Zod Validation\n(HTTP, Transform, Delay, Notify, Cond, End)"]
  S5 -->|Errors| ERR["ValidationResult (valid=false)\nAPI returns 422 · Canvas highlights red"]
  S5 -->|Valid| EG["ExecutionGraph\n+ topologicalOrder + parallelLayers\n+ deterministic SHA-256 hash"]
```
