import {
  BONUS_FORFEIT_REASONS,
  BONUS_GRANT_ENTRY_TYPES,
  BONUS_GRANT_SOURCES,
  BONUS_GRANT_STATUSES,
  PROMO_OFFER_STATUSES,
  BonusGrantSourceSchema,
} from '@openora/core/contracts';
import { offerContract, offerAdminContract } from './offer.js';
import { grantContract, grantAdminContract } from './grant.js';
import { fundsAdminContract, balanceContract } from './funds.js';
import { conversionAdminContract } from './conversion.js';
import { weightAdminContract } from './weight.js';

export {
  BONUS_FORFEIT_REASONS,
  BONUS_GRANT_ENTRY_TYPES,
  BONUS_GRANT_SOURCES,
  BONUS_GRANT_STATUSES,
  PROMO_OFFER_STATUSES,
  BonusGrantSourceSchema,
};
export * from './agent-tools.js';
export * from './shared.js';
export * from './grant.js';
export * from './weight.js';
export * from './offer.js';
export * from './funds.js';
export * from './wagering.js';
export * from './conversion.js';

export const bonusContract = {
  offers: offerContract,
  admin: {
    players: fundsAdminContract,
    grants: { ...grantAdminContract, ...conversionAdminContract },
    offers: offerAdminContract,
    weights: weightAdminContract,
  },
  balance: balanceContract,
  grants: grantContract,
};
