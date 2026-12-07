# System design

The whole platform in one place: the single `@openora/core` package and its domains, the
contract spine, the plugin host, the adapter ports, the three async seams, and how a
downstream consumer overlays proprietary code. Current counts live in the generated
`docs/catalog.json`, not in this prose.

> **Packaging note (ADR-0025, 2026-06-16):** the foundation + engine + free domains
> now ship as ONE published package, `@openora/core`, with subpaths (`@openora/core/contracts`,
> `@openora/core/react`, `@openora/core/server`, `@openora/core/compliance`, and per-module subpaths).
> The diagrams below show the LOGICAL module layout (contract spine, plugin host, adapters,
> domains) which is unchanged - only the distribution unit collapsed. The diagram specifier
> names (`@openora/orpc-contract`, `@openora/shared-schemas`, `@openora/adapters`, `@openora/db`, `@openora/auth`,
> `@openora/api-runtime`, `@openora/plugin-host`, `@openora/react`) are now subpaths of `@openora/core`.

For rationale see the [ADRs](../adr/) — especially [ADR-0025](../adr/0025-single-core-package-with-module-subpaths.md)
(single `@openora/core` package, supersedes ADR-0024 packaging), [ADR-0024](../adr/0024-domain-as-package-and-distribution-tiers.md)
(domain-as-package + distribution, supersedes ADR-0022), [ADR-0021](../adr/0021-everything-is-an-add-on.md)

- [ADR-0020](../adr/0020-editions-and-add-on-modules.md) (the add-on / editions tier, removed 2026-07-26 - every module now ships in core),
  [ADR-0014/0016/0017](../adr/) (seams, envelope, outbox). Consumer wiring: [downstream-consumer.md](../guides/downstream-consumer.md).

## 1. Mega architecture — the whole system

```mermaid
flowchart TB
  %% ============ TIER 2: CONSUMER (non-shared IP) ============
  subgraph T2["TIER-2 · Consumer repo (proprietary, non-shared IP, never published to OSS)"]
    direction TB
    subgraph T2UI["Custom UI (DaisyUI + Tailwind)"]
      WEB["apps/web<br/>player frontend"]
      BO["apps/backoffice<br/>admin panel"]
      UIPKG["packages/ui<br/>design system"]
    end
    subgraph T2GAMES["Custom first-party games (plug into casino game seam)"]
      JW["Wheel-spin game"]:::game
      CF["Coin-toss PvP game"]:::game
      MN["Grid-reveal PvP game"]:::game
      RR["Chamber-elimination game"]:::game
      DD["Dice-roll PvP game"]:::game
      GR["Peer gifting & giveaway feature"]:::game
    end
    subgraph T2VEND["Vendor adapters (implement @openora/core/contracts ports)"]
      FB["Payment processor<br/>PSP integration"]:::vend
      SS["KYC provider"]:::vend
      EM["Game aggregator"]:::vend
      ABLY["Realtime transport"]:::vend
      MAIL["Email + SMS provider"]:::vend
    end
    APIHOST["consumer apps/api<br/>createApp() host<br/>extensions.config.ts"]:::host
    INFRA2["consumer infrastructure<br/>any Node runtime + Postgres"]:::host
  end

  %% ============ SDK ============
  subgraph SDK["@openora/core/react · headless SDK (browser)"]
    HOOKS["data hooks · auth · transport"]
    TC["typed oRPC client<br/>(zero codegen)"]
    OAPI["runtime OpenAPI reference"]
  end

  %% ============ ENGINE (@openora/core/server) ============
  subgraph RT["@openora/core/server · createApp() (node engine)"]
    PH["plugin-host<br/>Plugin · ModuleRegistry · selectServiceEntries"]
    DI["Container<br/>tokens to factories (last-wins overlay)"]
    HONO["Hono + oRPC OpenAPIHandler<br/>validation · live OpenAPI reference"]
    GATE["defineServices placement<br/>selected service filter"]
  end

  %% ============ CONTRACT SPINE (@openora/core/contracts + /compliance) ============
  subgraph SPINE["@openora/core/contracts + /compliance (isomorphic)"]
    ZOD["/contracts<br/>Zod schemas · events.ts · igaming-config"]
    OC["/contracts<br/>composeContract + health (no aggregation)"]
    ADP["/contracts<br/>adapter port tokens (createToken)"]
    CINV["/compliance<br/>sealed tokens + invariants"]
  end

  %% ============ DOMAINS (subpaths of @openora/core, ADR-0025) ============
  subgraph D1["@openora/core/server (engine) + admin/audit domains"]
    AUDIT["audit ⟨audit_log⟩ · @openora/core/audit"]:::core
    IAM["iam ⟨roles·perms·invites⟩ · @openora/core/iam"]:::core
    ADMC["admin-console (read API via ports) · @openora/core/admin-console"]:::core
    DBPKG["@openora/core/server: db (Drizzle · migrate)"]:::kern
    AUTHPKG["@openora/core/server: auth (better-auth)"]:::kern
  end
  subgraph D2["@openora/core/pam · player account mgmt"]
    IDENT["identity ⟨user·session·2fa⟩"]:::core
    PROF["profile ⟨player⟩"]:::core
    PM["player-management (PAM)"]:::gated
  end
  subgraph DCOMP["@openora/core/compliance · RG/KYC"]
    COMP["compliance ⟨geo_rule·game_geo_rule·provider_geo_rule·user_limit⟩"]:::core
  end
  subgraph D3["@openora/core/wallet · money"]
    WAL["wallet ⟨wallet·wallet_transaction⟩"]:::core
  end
  subgraph D4["@openora/core/casino · games"]
    GAM["gaming ⟨Game·GameRound⟩"]:::core
    LOB["lobby ⟨categories·featured⟩"]:::core
  end
  subgraph D6["@openora/core/engagement · CRM/social"]
    CHAT["chat ⟨ChatRoom·ChatMessage⟩"]:::core
    NOT["notifications ⟨notification⟩"]:::core
  end
  subgraph D7["@openora/core/cms · content"]
    CMS["cms ⟨page·banner⟩"]:::core
  end

  %% ============ PORTS / SEAMS ============
  subgraph PORTS["Ports (hexagonal seams · core set shown)"]
    P_PAY["PAYMENT_ADAPTER"]:::port
    P_KYC["KYC_ADAPTER"]:::port
    P_GEO["GEO_IP_ADAPTER"]:::port
    P_GAME["GAME_ADAPTER"]:::port
    P_RNG["RNG_ADAPTER"]:::port
    P_AGG["AGGREGATOR_ADAPTER"]:::port
    P_MAIL["SEND_EMAIL"]:::port
    P_NOTI["NOTIFICATION_DELIVERY_ADAPTER"]:::port
    P_ADMIN["ADMIN_PERMISSION_RESOLVER"]:::port
    P_AUD["AUDIT_WRITER"]:::port
    P_WCMD["WALLET_COMMANDS (sync cmd port)"]:::port
    P_RT["REALTIME_TRANSPORT"]:::port
    P_BROK["MESSAGE_BROKER"]:::seam
    P_JOB["JOB_QUEUE"]:::seam
    P_OUT["OUTBOX"]:::seam
  end

  %% ============ DATA + INFRA ============
  subgraph DATA["Stores + infra overlays"]
    PG[("PostgreSQL 18")]:::data
    REDIS[("Redis to BullMQ<br/>(REDIS_URL)")]:::data
    RMQ[("RabbitMQ to Kafka<br/>(AMQP_URL)")]:::data
    BUS["EventBus envelope<br/>domain events"]:::seam
  end

  %% ---- wiring ----
  WEB & BO --> HOOKS --> TC --> OAPI -->|HTTP /api| HONO
  APIHOST --> RT
  T2GAMES -->|register plugin| GAM
  FB -.->|binds| P_PAY
  SS -.->|binds| P_KYC
  EM -.->|binds| P_AGG
  ABLY -.->|binds| P_RT
  MAIL -.->|binds| P_MAIL

  HONO --> PH --> DI
  PH --> GATE
  RT --> SPINE
  OC --> TC
  ZOD --> OC

  D1 & D2 & DCOMP & D3 & D4 & D6 & D7 --> DI
  WAL ==>|owns| P_WCMD
  GAM ==>|debit tx| P_WCMD
  IAM -->|dependsOn| IDENT
  PM -.->|reads /schema| PROF
  LOB -.->|reads /schema| GAM

  WAL --> P_PAY
  IDENT --> P_KYC & P_MAIL & P_NOTI
  IAM --> P_ADMIN & P_MAIL
  COMP --> P_GEO
  AUDIT --> P_AUD
  GAM --> P_GAME & P_RNG
  CHAT --> P_RT
  NOT --> P_NOTI

  D1 & D2 & D3 & D4 & D6 & D7 -->|after commit| BUS
  BUS --- P_BROK
  P_BROK -.->|AMQP_URL overlay| RMQ
  P_JOB -.->|REDIS_URL overlay| REDIS
  P_OUT --> PG
  DBPKG --> PG
  D1 & D2 & D3 & D4 & D6 & D7 --> DBPKG

  classDef game fill:#fde2e2,stroke:#c0392b,color:#000
  classDef vend fill:#f9c0c0,stroke:#a93226,color:#000
  classDef host fill:#d6eaf8,stroke:#2471a3,color:#000
  classDef core fill:#d5f5e3,stroke:#1e8449,color:#000
  classDef gated fill:#fdebd0,stroke:#ca6f1e,color:#000
  classDef kern fill:#aed6f1,stroke:#1f618d,color:#000
  classDef port fill:#e8daef,stroke:#6c3483,color:#000
  classDef seam fill:#f5cba7,stroke:#935116,color:#000
  classDef data fill:#fcf3cf,stroke:#9a7d0a,color:#000
```

## 2. Publishing & distribution model (ADR-0025)

The single `@openora/core` package ships under one fixed version (Changesets, no
cross-domain version skew). A consumer installs the one core package; its subpaths expose
all 15 modules (`@openora/core/<domain>/<module>` routes). The runtime contract is composed
only in the consumer's `createApp()` call via `composeContract` - that is what keeps every
subset independently usable.

```mermaid
flowchart LR
  subgraph SRC["Workspace packages (ONE published core + published tooling)"]
    direction TB
    CORE["@openora/core - THE published package (ADR-0025)<br/>all 15 modules as subpaths · /contracts · /react · /server · /compliance"]
    DEV["dev/tooling (published separate): @openora/mcp · @openora/testing · @openora/config"]
  end
  REG[["Package Registry<br/>your-org/oss<br/>1 fixed version (Changesets)"]]
  subgraph CONS["Consumers"]
    INST["install @openora/core<br/>(enable the domains you need via extensions.config.ts)"]
    LINK["local dev: link override to a side-by-side checkout"]
    T2X["Tier-2 overlays: games · vendor adapters · UI"]
  end

  CORE -->|"changeset publish (CI_JOB_TOKEN)"| REG
  REG --> INST
  REG -. dev override .-> LINK
  INST --> T2X
  T2X -.->|"plugin/adapter seams"| INST

  subgraph EXPORTS["@openora/core exposes subpaths"]
    E0["/contracts (isomorphic Zod)"]
    E1["/server (node engine · plugins)"]
    E2["/react (headless SDK · hooks)"]
    E3["/<domain>/<module> (per-module routes · schema)"]
  end
  CORE --- EXPORTS
```

## 3. Ports & adapters — default (mock) ↔ vendor overlay

```mermaid
flowchart LR
  subgraph CONSUMERS["Module consumes port (interface only)"]
    wal2["wallet"]; idn2["identity"]; gam2["gaming"]; cmp2["compliance"]
    cht2["chat"]; iam2["iam"]; aud2["audit"]; not2["notifications"]
  end
  subgraph TOKENS["@openora/core/contracts adapter tokens"]
    t1["PAYMENT_ADAPTER"]; t2["KYC_ADAPTER"]; t3["GAME_ADAPTER"]; t4["RNG_ADAPTER"]
    t5["GEO_IP_ADAPTER"]; t6["AGGREGATOR_ADAPTER"]; t7["REALTIME_TRANSPORT"]
    t8["SEND_EMAIL"]; t9["NOTIFICATION_DELIVERY_ADAPTER"]; t10["ADMIN_PERMISSION_RESOLVER"]; t11["AUDIT_WRITER"]
  end
  subgraph DEFAULT["Default impl (in plugin - dev/test/CI)"]
    d1["MockPaymentAdapter"]; d2["MockKycAdapter"]; d3["MockGameAdapter"]; d4["DefaultRng"]
    d5["StubGeoIp"]; d6["MockAggregator"]; d7["InProcessTransport"]; d8["ConsoleEmail"]
  end
  subgraph OVERLAY["Vendor overlay (consumer rebinds token — last-wins)"]
    v1["Payment processor"]; v2["KYC vendor"]; v6["Game aggregator"]; v7["Realtime service"]; v8["Email/SMS service"]
  end

  wal2-->t1; idn2-->t2 & t8 & t9; gam2-->t3 & t4; cmp2-->t5
  cht2-->t7; iam2-->t10 & t8; aud2-->t11; not2-->t9

  t1-->d1; t2-->d2; t3-->d3; t4-->d4; t5-->d5; t6-->d6; t7-->d7; t8-->d8
  t1-.->v1; t2-.->v2; t6-.->v6; t7-.->v7; t8-.->v8
```

## 4. Money + event lifecycle (game round → wallet debit → fan-out)

```mermaid
sequenceDiagram
  participant C as Consumer UI
  participant H as Hono+oRPC
  participant G as gaming.service
  participant W as WALLET_COMMANDS
  participant DB as Postgres (tx)
  participant EB as EventBus/Outbox
  participant N as notifications / other subscribers
  C->>H: POST /gaming/rounds/start (validated by Zod)
  H->>G: startRound(userId, gameId, stake)
  G->>DB: BEGIN tx - insert GameRound
  G->>W: debit(tx, {userId, stake})
  W->>DB: update wallet balance (atomic)
  DB-->>G: COMMIT
  G->>EB: emit "gaming.round.started" (after commit / outbox if durable)
  EB-->>N: fan-out (idempotent handlers)
  Note over EB: in-process default · RabbitMQ overlay on AMQP_URL · at-least-once
  G-->>C: round result
```

## 5. Deployment topology: monolith and split services (defineServices)

```mermaid
flowchart TB
  CODE["Single codebase · extensions.config.ts<br/>defineExtensions · defineServices"]
  CODE --> MONO["no service selected: every module<br/>API replicas: JOB_WORKERS=!reports.*"]
  CODE --> WORKER["same plugins and SERVICE_NAME, no ingress<br/>JOB_WORKERS=reports.*"]
  CODE --> SPLIT["services.select(name): home modules plus derived routeless ones<br/>own SERVICE_NAME (pnpm create:service)"]
  MONO & WORKER & SPLIT ---|"Redis Streams events · BullMQ jobs (REDIS_URL)"| REDIS[("Redis")]
  MONO & WORKER & SPLIT --- PG[("PostgreSQL")]
```

`defineServices` gives every domain module one home service; `createApp({ service })` boots the
selected service's home modules with routes and derives the rest without routes: what they depend
on and the binders of the ports they require or enforce as controls, never of optional ports
([ADR-0069](../adr/0069-typed-service-placement.md)). Infra overlays load in every service, and
`remote` declares the domains a split reaches over the internal API. It logs each optional port still unbound,
with what the module skips without it, and refuses to boot over a control port (an RG limit, a
geo check, an audit record, AdminGuard's database grants) left unbound while the plugin list has
the module that binds it. A split service
needs a `SERVICE_NAME` of its own - its consumer group - while an instance that only takes a
share of the queues keeps the replicas' `SERVICE_NAME`, so it competes for events rather than
receiving a copy. `JOB_WORKERS` picks the queues a process consumes
([ADR-0049](../adr/0049-per-process-job-worker-selection.md)).

## Reference - domain -> modules -> tables -> routes

`docs/catalog.json` is the generated surface: every module, table, route, adapter port and
event. It is written by `pnpm gen:catalog` on install and by the `post-merge` / `post-checkout`
hooks, so it is always current. Query it directly, or use the `oss-dev` MCP tools
(`catalog-overview`, `list-modules`, `describe-module`, `list-routes`, `list-adapters`).

## Cross-domain edges (lint-enforced — ADR-0015)

| From → To                   | Channel                                                        |
| --------------------------- | -------------------------------------------------------------- |
| iam → identity              | `dependsOn` (load order)                                       |
| gaming → wallet             | `WALLET_COMMANDS` synchronous command port (same `tx`, atomic) |
| player-management → profile | read-only `@openora/core/pam/schema/profile`                   |
| lobby → gaming              | read-only `@openora/core/casino/schema/gaming`                 |
| any → any                   | domain **events** via `EventBus` — never money                 |

The adapter ports and 3 async seams (`MESSAGE_BROKER`, `JOB_QUEUE`, `REALTIME_TRANSPORT`) plus
the transactional `OUTBOX` carry everything else. Money and needed-now reads stay synchronous
and transactional; nothing else imports another module's internals.
