import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MONEY_MODULE_IDS,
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
import { ADMIN_GUARD } from '../../auth/index.js';
import { DRIZZLE } from '../../db/index.js';
import { ADMIN_GUARD_CONTROLS } from '../admin-guard-controls.js';
import { loadExtensions } from '../load-extensions.js';
import { importPlugin, type PluginEntry } from '../load-plugins.js';
import { selectServiceEntries } from '../service-placement.js';
import { servicesByHome } from '../../../testing/service-placement.js';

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

const CHAT_ON_ITS_OWN_DATABASE: Scenario = {
  name: 'chat on its own database',
  home: ['chat', 'chat-commands', 'social'],
  handListRouteless: ['identity', 'audit', 'iam', 'mail'],
  env: {
    IDENTITY_SERVICE_URL: 'http://identity.internal',
    INTERNAL_API_SECRETS: 's'.repeat(32),
  },
};

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'money with identity routeless',
    home: ['audit', 'iam', 'compliance', ...MONEY_MODULE_IDS],
    handListRouteless: ['identity', 'player-management', 'mail', 'tag', 'chat'],
  },
  {
    name: 'money with sportsbook',
    home: [
      ...MONEY_MODULE_IDS,
      'testing-geo-ip',
      'testing-exchange-rate-provider',
      'testing-sportsbook-provider',
    ],
    handListRouteless: [
      'identity',
      'compliance',
      'audit',
      'iam',
      'player-management',
      'mail',
      'tag',
      'chat',
    ],
    extraEntries: SPORTSBOOK_ENTRIES,
  },
  {
    name: 'money with platform writes',
    home: [...MONEY_MODULE_IDS],
    handListRouteless: [
      'identity',
      'compliance',
      'audit',
      'player-management',
      'mail',
      'iam',
      'tag',
      'chat',
    ],
  },
  CHAT_ON_ITS_OWN_DATABASE,
];

const BOOT_ENV = { AUTH_SECRET: 'a'.repeat(64) };

async function derive({ home, extraEntries = [], env = {} }: Scenario) {
  for (const [key, value] of Object.entries({ ...BOOT_ENV, ...env })) {
    vi.stubEnv(key, value);
  }
  const entries = [...BOOT_TEST_APP_ENTRIES, ...(await loadExtensions()), ...extraEntries];
  const service = servicesByHome(entries, {
    services: ['selected', 'rest'],
    homeOf: (id) => (home.includes(id) ? 'selected' : 'rest'),
  }).select('selected');
  const { entries: loaded } = await selectServiceEntries<CoreTokenCatalog>({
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

  it('keeps compliance and the money modules out of a chat service whose identity serves no routes', async () => {
    const { loaded } = await derive(CHAT_ON_ITS_OWN_DATABASE);
    expect(loaded.filter((id) => ['compliance', ...MONEY_MODULE_IDS].includes(id))).toEqual([]);
  }, 120_000);
});
