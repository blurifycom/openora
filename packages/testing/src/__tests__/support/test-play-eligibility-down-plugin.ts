import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLAY_ELIGIBILITY, type PlayEligibilityPort } from '@openora/core/contracts';
import { globalStore } from './global-store.js';

type OutageState = { down: boolean };

const OUTAGE_STORE = Symbol.for('openora.testing.play-eligibility-outage');
const isOutageState = (value: unknown): value is OutageState =>
  typeof value === 'object' && value !== null && 'down' in value;
const state = globalStore(OUTAGE_STORE, isOutageState, (): OutageState => ({ down: false }));

export const playEligibilityDown = () => {
  state.down = true;
};

export const playEligibilityUp = () => {
  state.down = false;
};

const answer = async () => {
  if (state.down) {
    throw new Error('play eligibility unavailable');
  }
  return null;
};

export default {
  id: 'testing-play-eligibility-down',
  dependsOn: ['identity'],
  register(ctx) {
    ctx.provide(
      PLAY_ELIGIBILITY,
      (): PlayEligibilityPort => ({
        isRestricted: async () => (await answer()) !== null,
        checkPlay: answer,
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
