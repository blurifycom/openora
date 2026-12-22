import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { GAME_ADAPTER, type GameAdapter } from '@openora/core/contracts';
import { GameLaunchRefusedError } from '@openora/core/casino/server';
import { globalStore } from './global-store.js';

type LaunchFailure = 'refused' | 'timeout';

export const launchFailures = globalStore(
  Symbol.for('openora.testing.launch-failures'),
  (value): value is Map<string, LaunchFailure> => value instanceof Map,
  () => new Map<string, LaunchFailure>(),
);

const adapter: GameAdapter = {
  async launchGame(gameId) {
    const failure = launchFailures.get(gameId);
    if (failure === 'refused') {
      throw new GameLaunchRefusedError();
    }
    if (failure === 'timeout') {
      throw new Error('the provider did not answer');
    }
    return { launchUrl: `https://game.test/${gameId}`, token: 'token' };
  },
  async endRound() {},
};

export default {
  id: 'testing-failing-game-launch',
  dependsOn: ['gaming'],
  register(ctx) {
    ctx.provide(GAME_ADAPTER, () => adapter);
  },
} satisfies Plugin<CoreTokenCatalog>;
