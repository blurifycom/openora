import type { User, ClientMeta } from '@openora/core/contracts';
import type {
  RequestCoolingOffInput,
  RgExclusion,
  RequestSelfExclusionInput,
} from '../../contract/index.js';
import { activateCoolingOff } from '../rg-exclusion/activate-cooling-off.js';
import { activateSelfExclusion } from '../rg-exclusion/activate-self-exclusion.js';
import type { RgSelfDeps } from './deps.js';

const SELF_SERVICE_REASON = 'Player self-service request';

export function requestCoolingOff(
  deps: RgSelfDeps,
  userId: User['id'],
  input: RequestCoolingOffInput,
  meta?: ClientMeta,
): Promise<RgExclusion> {
  return activateCoolingOff(deps.rg, {
    userId,
    input: { userId, durationHours: input.durationHours, reason: SELF_SERVICE_REASON },
    actorId: userId,
    initiatedBy: 'player',
    meta,
  });
}

export function requestSelfExclusion(
  deps: RgSelfDeps,
  userId: User['id'],
  input: RequestSelfExclusionInput,
  meta?: ClientMeta,
): Promise<RgExclusion> {
  return activateSelfExclusion(deps.rg, {
    userId,
    input: {
      userId,
      isPermanent: input.isPermanent,
      ...(input.durationMonths === undefined ? {} : { durationMonths: input.durationMonths }),
      reason: SELF_SERVICE_REASON,
      confirm: true,
    },
    actorId: userId,
    initiatedBy: 'player',
    meta,
  });
}
