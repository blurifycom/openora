import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CACHE,
  IGAMING_CONFIG,
  JOB_QUEUE,
  MESSAGE_BROKER,
  OUTBOX,
  PLATFORM_CONFIG,
  RATE_LIMITER,
  REALTIME_CLIENT_AUTHORIZER,
  REALTIME_TRANSPORT,
  SCHEDULED_JOB_OBSERVER,
} from '@openora/core/contracts';
import { EVENT_BUS } from '../../kernel/index.js';
import type { CoreTokenCatalog } from '../../runtime/core-token-catalog.js';
import { ADMIN_GUARD, AUTH_SESSION, LOCAL_SESSION_RESOLVER } from '../../auth/index.js';
import { DRIZZLE } from '../../db/index.js';
import { ADMIN_GUARD_CONTROLS } from '../../runtime/create-app.js';
import { loadExtensions } from '../load-extensions.js';
import { importPlugin, type PluginEntry } from '../load-plugins.js';
import { defineServices, selectServiceEntries } from '../service-placement.js';

const HOST_BOUND: ReadonlySet<symbol> = new Set([
  DRIZZLE,
  OUTBOX,
  EVENT_BUS,
  SCHEDULED_JOB_OBSERVER,
  JOB_QUEUE,
  RATE_LIMITER,
  CACHE,
  MESSAGE_BROKER,
  REALTIME_TRANSPORT,
  REALTIME_CLIENT_AUTHORIZER,
  AUTH_SESSION,
  LOCAL_SESSION_RESOLVER,
  ADMIN_GUARD,
  IGAMING_CONFIG,
  PLATFORM_CONFIG,
]);

const testingPlugin = (file: string): PluginEntry => ({
  id: `testing-${file.replace(/-plugin$/, '')}`,
  path: fileURLToPath(new URL(`../../../../../testing/src/test-${file}.ts`, import.meta.url)),
});

const BOOT_TEST_APP_ENTRIES = ['registration-config-plugin', 'email-capture-plugin'].map(
  testingPlugin,
);
const SPORTSBOOK_ENTRIES = [
  'geo-ip-plugin',
  'exchange-rate-provider-plugin',
  'sportsbook-provider-plugin',
].map(testingPlugin);

type Scenario = {
  name: string;
  home: readonly string[];
  handListRouteless: readonly string[];
  extraEntries?: readonly PluginEntry[];
  env?: Record<string, string>;
};

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'money with identity routeless',
    home: ['audit', 'iam', 'compliance', 'exchange-rate', 'wallet'],
    handListRouteless: ['identity', 'player-management', 'mail', 'tag', 'chat', 'gaming'],
  },
  {
    name: 'money with sportsbook',
    home: [
      'wallet',
      'betting',
      'testing-geo-ip',
      'testing-exchange-rate-provider',
      'testing-sportsbook-provider',
    ],
    handListRouteless: [
      'identity',
      'compliance',
      'audit',
      'iam',
      'exchange-rate',
      'player-management',
      'mail',
      'tag',
      'chat',
      'gaming',
    ],
    extraEntries: SPORTSBOOK_ENTRIES,
  },
  {
    name: 'money with platform writes',
    home: ['wallet'],
    handListRouteless: [
      'identity',
      'compliance',
      'audit',
      'player-management',
      'mail',
      'iam',
      'exchange-rate',
      'tag',
      'chat',
      'gaming',
    ],
  },
  {
    name: 'chat on its own database',
    home: ['chat', 'chat-commands', 'social'],
    handListRouteless: [
      'identity',
      'audit',
      'iam',
      'mail',
      'compliance',
      'player-management',
      'wallet',
      'exchange-rate',
      'gaming',
      'tag',
    ],
    env: {
      IDENTITY_SERVICE_URL: 'http://identity.internal',
      INTERNAL_API_SECRETS: 'parity-test-secret-0123456789abcdef',
    },
  },
];

const BOOT_ENV = { AUTH_SECRET: 'parity-test-auth-secret-0123456789abcdef' };

async function derive({ home, extraEntries = [], env = {} }: Scenario) {
  for (const [key, value] of Object.entries({ ...BOOT_ENV, ...env })) {
    vi.stubEnv(key, value);
  }
  const entries = [...BOOT_TEST_APP_ENTRIES, ...(await loadExtensions()), ...extraEntries];
  const service = defineServices(entries, {
    services: ['selected', 'rest'],
    placement: Object.fromEntries<'selected' | 'rest'>(
      entries
        .filter((e) => e.kind !== 'infra')
        .map((e) => [e.id, home.includes(e.id) ? 'selected' : 'rest']),
    ),
  }).select('selected');
  const loaded = await selectServiceEntries<CoreTokenCatalog>({
    entries,
    service,
    readPlugin: (entry) => importPlugin(entry),
    hostControls: ADMIN_GUARD_CONTROLS,
    isBound: (port) => HOST_BOUND.has(port),
  });
  return {
    loaded: loaded.map(({ id }) => id),
    routeless: loaded.filter((e) => e.noRoutes).map(({ id }) => id),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('derived routeless closure over the shipped plugins', () => {
  it.each(SCENARIOS)(
    '$name loads every module its hand list loaded',
    async (scenario) => {
      const { loaded, routeless } = await derive(scenario);
      const handListLoaded = [...scenario.home, ...scenario.handListRouteless];
      expect(handListLoaded.filter((id) => !loaded.includes(id))).toEqual([]);
      expect(scenario.home.filter((id) => routeless.includes(id))).toEqual([]);
      expect({
        routeless,
        beyondHandList: routeless.filter((id) => !handListLoaded.includes(id)),
      }).toMatchSnapshot();
    },
    120_000,
  );
});
