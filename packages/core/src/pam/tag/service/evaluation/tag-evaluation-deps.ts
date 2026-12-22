import type {
  WalletReader,
  IdentityReader,
  AdminUserDirectory,
  JobQueueAdapter,
  WithdrawalScreener,
} from '@openora/core/contracts';
import { createLogger, once } from '@openora/core/server';
import type { TagDeps, TagRuleDeps } from '../shared/deps.js';

export type TagEvaluationServiceDeps = {
  tag: TagDeps;
  rule: TagRuleDeps;
  walletReader: WalletReader;
  identityReader: IdentityReader;
  adminUserDirectory: AdminUserDirectory;
  jobQueue: JobQueueAdapter;
  withdrawalScreener?: WithdrawalScreener;
};

export type TagEvaluationDeps = TagEvaluationServiceDeps & { warnNoLastDepositAts: () => void };

const logger = createLogger('pam-tag-evaluation');

export function createTagEvaluationDeps(deps: TagEvaluationServiceDeps): TagEvaluationDeps {
  return {
    ...deps,
    warnNoLastDepositAts: once(() =>
      logger.warn(
        'the bound WALLET_READER has no getLastDepositAts - recent_depositor is neither assigned nor swept',
      ),
    ),
  };
}
