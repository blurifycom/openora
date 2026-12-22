import type { GameGeoRuleCommands } from '@openora/core/contracts';
import type { GeoDeps } from '../shared/geo-deps.js';
import { replaceGameGeoRules } from './replace-game-geo-rules.js';

export function createGameGeoRuleCommands(deps: GeoDeps): GameGeoRuleCommands {
  return { replaceGameGeoRules: (input) => replaceGameGeoRules(deps, input) };
}
