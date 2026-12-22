import { betContract, betAdminContract } from './bet.js';
import { configAdminContract } from './config.js';
import { debtAdminContract } from './debt.js';
import { findingAdminContract } from './finding.js';
import { reportAdminContract } from './report.js';
import { restrictionAdminContract } from './restriction.js';
import { sportsbookSessionContract } from './session.js';

export {
  SportsbookBetLegSchema,
  SportsbookBetResultSchema,
  SportsbookBetStatusSchema,
  SportsbookCancelReasonSchema,
} from '@openora/core/contracts';
export * from './agent-tools.js';
export * from './bet.js';
export * from './debt.js';
export * from './finding.js';
export * from './shared.js';
export * from './config.js';
export * from './session.js';
export * from './restriction.js';
export * from './report.js';

export const sportsbookContract = {
  ...betContract,
  ...sportsbookSessionContract,
};

export const sportsbookAdminContract = {
  ...betAdminContract,
  ...configAdminContract,
  ...debtAdminContract,
  ...findingAdminContract,
  ...reportAdminContract,
  ...restrictionAdminContract,
};
