import type { AdminCaller } from '@openora/core/server';
import type { AlignSportsbookBetOutput } from '../../contract/index.js';
import type { SportsbookBetRow } from '../../schema/index.js';
import { toAdminBet } from './bet.mappers.js';
import { applyAlignment } from './apply-alignment.js';
import type { AlignDeps } from './bet.types.js';
import { findAlignedBet } from './find-aligned-bet.js';
import { observeBet } from './observe-bet.js';

export async function alignSportsbookBet(
  deps: AlignDeps,
  id: SportsbookBetRow['id'],
  actor: AdminCaller,
): Promise<AlignSportsbookBetOutput> {
  const observedAt = await findAlignedBet(deps, id);
  const providerStatus = await observeBet(deps, observedAt);
  const applied = await applyAlignment(deps, observedAt, providerStatus, actor);
  return { bet: toAdminBet(await findAlignedBet(deps, id)), providerStatus, applied };
}
