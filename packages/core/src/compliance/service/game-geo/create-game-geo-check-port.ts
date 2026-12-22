import type { GameGeoCheckPort } from '@openora/core/contracts';
import { listGloballyBlockedCountries } from '../country-rule/list-globally-blocked-countries.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { checkGame } from './check-game.js';
import { listGeoRulePairs } from './list-geo-rule-pairs.js';

export function createGameGeoCheckPort(deps: GeoDeps): GameGeoCheckPort {
  return {
    checkGame: (input) => checkGame(deps, input),
    listGloballyBlockedCountries: () => listGloballyBlockedCountries(deps),
    listGeoRulePairs: (filter) => listGeoRulePairs(deps, filter),
  };
}
