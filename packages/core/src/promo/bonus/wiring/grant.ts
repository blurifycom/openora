import type {
  BonusLifecycleCommands,
  BonusForfeitOutcome,
  BonusForfeitHeldArgs,
  BonusGrantArgs,
  BonusGrantCommands,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { grantBonus } from '../service/grant/grant-bonus.js';
import { forfeitGrant } from '../service/grant/forfeit-grant.js';
import { forfeitHeldGrants } from '../service/grant/forfeit-held-grants.js';
import { GrantNotFoundError, GrantNotForfeitableError } from '../service/grant/grant.errors.js';
import type { GrantDeps, GrantLifecycleDeps } from '../service/shared/deps.js';

export function createBonusLifecyclePort(service: GrantLifecycleDeps): BonusLifecycleCommands {
  return {
    async forfeit(grantId, reason, note): Promise<BonusForfeitOutcome> {
      try {
        const closed = await forfeitGrant(service, { grantId, reason, note });
        return {
          ok: true,
          grantId: closed.grantId,
          userId: closed.userId,
          currency: closed.currency,
          forfeitedAmount: closed.forfeitedAmount,
        };
      } catch (err) {
        if (err instanceof GrantNotFoundError) {
          return { ok: false, reason: 'not_found' };
        }
        if (err instanceof GrantNotForfeitableError) {
          return { ok: false, reason: 'not_forfeitable' };
        }
        throw err;
      }
    },
    async forfeitHeld(tx: DrizzleTx, args: BonusForfeitHeldArgs) {
      const closed = await forfeitHeldGrants(service, tx, args);
      return closed.map(({ grantId, userId, currency, forfeitedAmount }) => ({
        grantId,
        userId,
        currency,
        forfeitedAmount,
      }));
    },
  };
}

export function bonusGrantPort(deps: GrantDeps): BonusGrantCommands {
  return { grant: (tx: DrizzleTx, args: BonusGrantArgs) => grantBonus(deps, tx, args) };
}
