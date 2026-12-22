const CORE = 'packages/core/src';
const TS = '{ts,tsx,mts,mjs,js}';

export const MONEY_PATHS = [
  '^packages/core/src/(wallet|compliance|audit|promo|sportsbook|money-remote|fx|casino/gaming|pam/identity|server/db/outbox)/',
  '(^|[-_./])(wallets?|payments?|custody|ledger|bonus(es)?|limits?|kyc|aml|audit|self-exclusion|exclusions?|responsible-gambling|rng|on-ramp|swaps?|turnover|eligibility|aggregator|exchange-rate|sportsbook|promo|compliance|gaming-commands|rg|geo|money|outbox|sealed|deposits?|withdraw(s|al|als)?|wager(s|ing)?|payouts?|cashouts?|settle(d|ment|ments)?|balances?)([-_./]|$)',
];

export const SEALED_TOKEN_NAMES = [
  'RG_SELF_EXCLUSION_SERVICE',
  'NATIONAL_SE_REGISTRY',
  'AML_SAR_WRITER',
  'LEDGER_WRITER',
  'AUDIT_WRITER',
  'GAME_OUTCOME_AUTHORITY',
  'BONUS_WAGERING',
  'BONUS_FUND_LOCKS',
  'RG_LIMIT_COOLING_TIMER',
  'AGE_VERIFICATION_GATE',
  'GEO_PLATFORM_DENY_LIST',
  'GDPR_DATA_RIGHTS_WORKFLOW',
  'LEDGER_PLAY_ELIGIBILITY',
  'PLAY_ELIGIBILITY_PROJECTION',
  'RG_LIMITS',
  'RG_LIMIT_LEDGER',
  'PLAY_ELIGIBILITY_SOURCE',
  'RG_LIMITS_SOURCE',
  'SESSION_LIMIT_CLOCK',
];

export const RULES = {
  version: 1,
  docLink: 'docs/standards/pr-description.md',
  core: `${CORE}/**`,
  always: ['## Goal', '## Decisions', '## What was tested', '## Consumer impact'],
  alwaysHints: {
    '## Goal': 'One or two sentences: the problem and the result.',
    '## Decisions': 'Chose, instead of, because; one bullet when the issue settled it.',
    '## Why': 'Found, cause, reproduced for a fix; else up to three bullets.',
    '## What was tested': 'The riskiest two or three hostile cases, one bullet each.',
    '## Consumer impact':
      'Exports, routes, events and config a consumer sees; compatible or breaking.',
  },
  lowOnlyGoal: ['docs-only', 'deps-only'],
  risk: [
    {
      id: 'money-wallet',
      label: 'risk:money',
      include: [`${CORE}/wallet/**`, `${CORE}/money-remote/**`],
    },
    {
      id: 'money-paths',
      label: 'risk:money',
      paths: MONEY_PATHS,
      exclude: ['docs/**', '**/*.{md,mdx}'],
    },
    {
      id: 'money-ledger',
      label: 'risk:money',
      include: [`${CORE}/**/*ledger*`, `${CORE}/**/*ledger*/**`],
    },
    {
      id: 'money-payment',
      label: 'risk:money',
      include: [
        `${CORE}/**/*{payment,payout,deposit,withdrawal,custody,swap,on-ramp,turnover,money,wager,balance}*`,
      ],
    },
    {
      id: 'money-bonus-promo',
      label: 'risk:money',
      include: [
        `${CORE}/promo/bonus/**`,
        `${CORE}/promo/gamification/**/*{payout,rakeback,reward,claim,cash,liability}*`,
      ],
    },
    {
      id: 'money-bet-settlement',
      label: 'risk:money',
      include: [
        `${CORE}/sportsbook/betting/**`,
        `${CORE}/casino/gaming/service/{gaming.service.ts,gaming/**}`,
        `${CORE}/casino/gaming/service/{ledger-game.service.ts,ledger-game/**}`,
      ],
    },
    {
      id: 'money-sql-table',
      label: 'risk:money',
      include: [`${CORE}/**/drizzle/migrations/*.sql`],
      patch:
        /"[a-z0-9_]*(?:ledger|balance|transaction)[a-z0-9_]*"|\b[a-z0-9_]+_(?:ledger|balance|transaction)s?\b|\b(?:ledger|balance|transaction)_[a-z0-9_]+\b/i,
    },
    {
      id: 'compliance-module',
      label: 'risk:compliance',
      include: [`${CORE}/compliance/**`, `${CORE}/compliance.ts`, `${CORE}/audit/**`],
    },
    {
      id: 'compliance-kyc',
      label: 'risk:compliance',
      include: [`${CORE}/**/*kyc*`, `${CORE}/**/*kyc*/**`],
    },
    {
      id: 'compliance-rg',
      label: 'risk:compliance',
      include: [
        `${CORE}/**/rg-*`,
        `${CORE}/**/*-rg-*`,
        `${CORE}/**/*{self-exclusion,responsible,play-eligibility,session-limit,cooling}*`,
        `${CORE}/pam/identity/service/eligibility/**`,
      ],
    },
    {
      id: 'compliance-aml',
      label: 'risk:compliance',
      include: [`${CORE}/**/*{aml,sar-,screen,blocklist}*`],
    },
    {
      id: 'compliance-geo',
      label: 'risk:compliance',
      include: [`${CORE}/**/*geo*`],
    },
    {
      id: 'compliance-age-gdpr',
      label: 'risk:compliance',
      include: [`${CORE}/**/*{age-verification,gdpr,data-rights}*`],
    },
    {
      id: 'auth-identity',
      label: 'risk:auth',
      include: [`${CORE}/pam/identity/**`, `${CORE}/iam/**`],
    },
    {
      id: 'auth-server',
      label: 'risk:auth',
      include: [`${CORE}/server/auth/**`, `${CORE}/server/mcp/authorize.ts`],
    },
    {
      id: 'auth-session-guard',
      label: 'risk:auth',
      include: [
        `${CORE}/**/*{admin-guard,permission,session,two-factor,reauth,login,mcp-token,trusted-device}*`,
      ],
    },
    {
      id: 'auth-guard-call',
      label: 'risk:auth',
      include: [`${CORE}/**/{plugin.ts,wiring/**}`, `${CORE}/**/router/**`],
      patch: /adminGuard|AdminGuard|ADMIN_GUARD/,
    },
    {
      id: 'sealed-registry',
      label: 'risk:sealed',
      include: [
        `${CORE}/compliance/sealed.ts`,
        `${CORE}/compliance/assert.ts`,
        `${CORE}/compliance.ts`,
        `${CORE}/contracts/adapters/token.ts`,
        `${CORE}/server/plugin-host/module-registry.ts`,
        `${CORE}/server/plugin-host/define-plugin.ts`,
      ],
    },
    {
      id: 'sealed-token-port',
      label: 'risk:sealed',
      include: [
        `${CORE}/contracts/adapters/audit.ts`,
        `${CORE}/contracts/adapters/bonus-wagering.ts`,
        `${CORE}/contracts/adapters/bonus-fund-locks.ts`,
        `${CORE}/contracts/adapters/play-eligibility.ts`,
        `${CORE}/contracts/adapters/rg-limits.ts`,
        `${CORE}/contracts/adapters/rng.ts`,
      ],
    },
    {
      id: 'sealed-implementation',
      label: 'risk:sealed',
      include: [
        `${CORE}/audit/service/{audit.service.ts,audit-writer.service.ts,audit/**}`,
        `${CORE}/promo/bonus/service/{wagering.service.ts,wagering/**}`,
        `${CORE}/promo/bonus/service/{fund-lock.service.ts,fund-lock/**}`,
        `${CORE}/promo/bonus/service/{grant-lifecycle.service.ts,grant-lifecycle/**}`,
        `${CORE}/wallet/service/{ledger-play-eligibility.service.ts,ledger-play-eligibility/**}`,
        `${CORE}/wallet/service/{ledger-rg-limits.service.ts,ledger-rg-limits/**}`,
        `${CORE}/compliance/service/{rg-limits-publisher.service.ts,rg-limits-publisher/**}`,
        `${CORE}/pam/identity/service/eligibility/**`,
        `${CORE}/money-remote/service/{remote-money-port.service.ts,remote-money-port/**}`,
      ],
    },
    {
      id: 'sealed-binding-call',
      label: 'risk:sealed',
      include: [`${CORE}/**/*.${TS}`],
      patch: /provideSealed|createSealedToken|SealedToken\b|SEALED_TOKENS/,
    },
    {
      id: 'sealed-token-in-plugin',
      label: 'risk:sealed',
      include: [`${CORE}/**/{plugin.ts,wiring/**}`],
      patch: new RegExp(`\\b(?:${SEALED_TOKEN_NAMES.join('|')})\\b`),
    },
    {
      id: 'shared-contracts',
      label: 'risk:shared',
      include: [`${CORE}/contracts/**`, `${CORE}/common/**`],
    },
    {
      id: 'shared-kernel',
      label: 'risk:shared',
      include: [`${CORE}/server/kernel/**`, `${CORE}/server/mcp/**`],
    },
    {
      id: 'shared-plugin-host',
      label: 'risk:shared',
      include: [`${CORE}/server/plugin-host/**`],
    },
    {
      id: 'shared-db',
      label: 'risk:shared',
      include: [`${CORE}/server/db/**`],
    },
    {
      id: 'shared-runtime',
      label: 'risk:shared',
      include: [`${CORE}/server/runtime/**`, `${CORE}/server/observability/**`],
    },
    {
      id: 'shared-barrels',
      label: 'risk:shared',
      include: [
        `${CORE}/*.ts`,
        `${CORE}/*/{index,server,contracts,react}.ts`,
        `${CORE}/server/index.ts`,
        'packages/core/package.json',
      ],
    },
    {
      id: 'shared-testing-harness',
      label: 'risk:shared',
      include: ['packages/testing/**'],
      exclude: ['**/__tests__/**', '**/*.{test,spec}.{ts,tsx,mts,mjs,js}', '**/*.{md,mdx}'],
    },
    {
      id: 'shared-ci-triage',
      label: 'risk:shared',
      include: ['.github/workflows/**', '.github/actions/**', 'tools/pr/**', 'CODEOWNERS'],
    },
  ],
  low: [
    {
      id: 'docs',
      include: ['docs/**', '**/*.{md,mdx}'],
      exclude: ['.rulesync/**', 'tools/templates/**'],
    },
    {
      id: 'tests',
      include: ['**/__tests__/**', '**/*.{test,spec}.{ts,tsx,mts,mjs,js}', `${CORE}/testing/**`],
    },
    {
      id: 'deps',
      include: ['pnpm-lock.yaml'],
    },
  ],
  sections: [
    {
      id: 'risk',
      heading: '## Risk',
      fromLabels: ['risk:money', 'risk:compliance', 'risk:auth', 'risk:sealed', 'risk:shared'],
      hint: 'Not covered, Revert leaves and Dropped findings bullets.',
    },
    {
      id: 'migration',
      heading: '## Migration',
      label: 'migration',
      include: [`${CORE}/**/drizzle/migrations/*.sql`],
      hint: 'Lock level, data loss, expand and contract step, backfill and rollback plan.',
    },
    {
      id: 'data-model',
      heading: '## Data model',
      include: [`${CORE}/**/schema.ts`, `${CORE}/**/schema/**`],
      hint: 'Tables and columns added, changed or removed, as a diagram or table.',
    },
    {
      id: 'env',
      heading: '## Env',
      include: [
        '**/{config.ts,config/**}',
        '**/.env.example',
        'extensions.config.ts',
        `${CORE}/server/kernel/platform-config-loader.ts`,
      ],
      exclude: ['**/drizzle.config.ts'],
      hint: 'Each new or changed variable or config field, its default and who sets it.',
    },
    {
      id: 'env-read',
      section: 'env',
      include: ['packages/**/*.{ts,mts,mjs,js}', 'apps/**/*.{ts,mts,mjs,js}'],
      exclude: ['**/__tests__/**', '**/*.test.ts'],
      patch: /process\.env\b/,
    },
    {
      id: 'endpoints',
      heading: '## Endpoints and permissions',
      include: [
        `${CORE}/**/contract/**`,
        `${CORE}/**/router/**`,
        `${CORE}/**/{plugin.ts,wiring/**}`,
      ],
      hint: 'Each route added or changed, who may call it and the guard it checks.',
    },
    {
      id: 'events',
      heading: '## Event and audit flow',
      include: [
        '**/{events.ts,events/**}',
        `${CORE}/**/outbox/**`,
        `${CORE}/**/*outbox*`,
        `${CORE}/audit/**`,
      ],
      hint: 'Events emitted or consumed and the audit record each state change writes.',
    },
    {
      id: 'event-emit',
      section: 'events',
      include: [`${CORE}/**/*.${TS}`],
      exclude: ['**/__tests__/**', '**/*.test.ts'],
      patch: /\bemit(?:InTransaction)?\(|\brecord(?:Many)?InTransaction\(|AUDIT_WRITER/,
    },
    {
      id: 'state',
      heading: '## State machine',
      enumChange: true,
      include: [`${CORE}/**/*.${TS}`, `${CORE}/**/drizzle/migrations/*.sql`],
      exclude: ['**/__tests__/**', '**/*.test.ts'],
      hint: 'States and transitions added or removed, as a diagram.',
    },
    {
      id: 'trace',
      heading: '## Trace',
      sameAs: 'endpoints',
      hint: 'Paste the CI backend trace report for the changed routes, or write not traced.',
    },
    {
      id: 'perf',
      heading: '## Performance',
      byLabel: 'perf',
      include: [
        `${CORE}/wallet/**`,
        `${CORE}/**/*ledger*`,
        `${CORE}/**/*session*`,
        `${CORE}/casino/gaming/service/{gaming.service.ts,gaming/**}`,
      ],
      exclude: ['**/__tests__/**', '**/*.test.ts', '**/drizzle/**', '**/*.{md,mdx}'],
      hint: 'Latency and lock numbers for the hot path, or not measured.',
    },
    {
      id: 'size',
      heading: '## Package size',
      byLabel: 'size',
      hint: 'The size report delta per subpath.',
    },
    {
      id: 'sample',
      heading: '## Sample output',
      include: ['tools/**', 'packages/create-openora/**', 'packages/*/bin/**', '**/scripts/**'],
      exclude: ['tools/__tests__/**', '**/*.md'],
      hint: 'A short run of the changed script or command and what it printed.',
    },
    {
      id: 'breaking',
      heading: '## Breaking change',
      label: 'breaking',
      byLabel: 'breaking',
      include: ['packages/core/package.json'],
      removedExport: true,
      hint: 'What breaks for a consumer and the migration path.',
    },
  ],
  migrationLabels: { changed: 'migration', dangerous: 'migration:dangerous' },
  semver: {
    majorMigrationRules: [
      'drop',
      'rename',
      'type-change',
      'not-null-no-default',
      'set-not-null',
      'unique-on-existing',
    ],
    minorSections: ['endpoints', 'events', 'env'],
    minorPaths: [`${CORE}/contracts/adapters/**`],
  },
  maxApiFiles: 3000,
};
