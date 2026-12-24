import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';
import { globalStore } from './global-store.js';

export const TRIGGER_TEST_TOPIC = 'gaming.ledger_game.projected';

type Heard = Record<'first' | 'second', string[]>;

const TRIGGER_STORE = Symbol.for('openora.testing.agent-triggers');
const isHeard = (value: unknown): value is Heard =>
  typeof value === 'object' && value !== null && 'first' in value && 'second' in value;

export const heardTriggers = globalStore(
  TRIGGER_STORE,
  isHeard,
  (): Heard => ({ first: [], second: [] }),
);

export default {
  id: 'testing-agent-trigger',
  dependsOn: ['identity', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: { termsVersion: 'test-v1' },
        agents: { triggers: { topics: [TRIGGER_TEST_TOPIC] } },
      }),
    );
    ctx.triggers.listen((_trigger, _payload, { eventId }) => {
      heardTriggers.first.push(eventId);
    });
    ctx.triggers.listen((_trigger, _payload, { eventId }) => {
      heardTriggers.second.push(eventId);
    });
  },
} satisfies Plugin<CoreTokenCatalog>;
