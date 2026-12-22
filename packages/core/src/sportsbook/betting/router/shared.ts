import { implementContract } from '@openora/core/server';
import { sportsbookAdminContract, sportsbookContract } from '../contract/index.js';
import type { BetQueryDeps, AlignDeps } from '../service/bet/bet.types.js';
import type { ConfigDeps } from '../service/config/config.types.js';
import type { DebtDeps } from '../service/debt/debt.types.js';
import type { FindingDeps } from '../service/finding/finding.types.js';
import type { RestrictionDeps } from '../service/restriction/restriction.types.js';
import type { SportsbookSessionDeps } from '../service/session/session.types.js';

export type SportsbookRouterDeps = {
  align: AlignDeps;
  bets: BetQueryDeps;
  config: ConfigDeps;
  debts: DebtDeps;
  findings: FindingDeps;
  restrictions: RestrictionDeps;
  sessions: SportsbookSessionDeps;
};

export const implementSportsbook = () =>
  implementContract({ ...sportsbookContract, ...sportsbookAdminContract });

export type SportsbookOs = ReturnType<typeof implementSportsbook>;
