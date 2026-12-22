import {
  AUDIT_WRITER,
  BONUS_GRANTS,
  EXCHANGE_RATE_READER,
  WALLET_READER,
  type BonusDepositCommands,
} from '@openora/core/contracts';
import { DRIZZLE, optionalPort, type DrizzleTx, type EventBus } from '@openora/core/server';
import { applyOfferDeposit } from '../service/offer/apply-offer-deposit.js';
import type { OfferDeps } from '../service/shared/deps.js';
import {
  bonusConfigOf,
  bonusLogger,
  bonusPlayEligibilityOf,
  type BonusContainer,
} from './shared.js';

export function offerDepsOf(c: BonusContainer): OfferDeps {
  return {
    drizzle: c.get(DRIZZLE),
    audit: c.get(AUDIT_WRITER),
    grants: c.get(BONUS_GRANTS),
    wallet: c.get(WALLET_READER),
    playEligibility: bonusPlayEligibilityOf(c),
    logger: bonusLogger,
    concurrency: bonusConfigOf(c).grantConcurrency,
    rates: optionalPort(c, EXCHANGE_RATE_READER),
  };
}

export function bonusDepositPort(deps: OfferDeps, bus: EventBus): BonusDepositCommands {
  return {
    async applyDeposit(tx: DrizzleTx, deposit) {
      for (const bonus of await applyOfferDeposit(deps, tx, deposit)) {
        await bus.emitInTransaction(tx, 'promo.bonus.granted', { ...bonus, source: 'deposit' });
      }
    },
  };
}
