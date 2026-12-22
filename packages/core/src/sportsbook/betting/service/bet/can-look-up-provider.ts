import type { SportsbookBetRow } from '../../schema/index.js';
import type { AlignDeps } from './bet.types.js';

export function canLookUpProvider(deps: AlignDeps, betProvider: SportsbookBetRow['provider']) {
  return deps.provider?.name === betProvider && deps.provider.getBetStatus !== undefined;
}
