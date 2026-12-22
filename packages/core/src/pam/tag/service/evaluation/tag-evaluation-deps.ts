import type {
  WalletReader,
  IdentityReader,
  AdminUserDirectory,
  JobQueueAdapter,
  WithdrawalScreener,
} from '@openora/core/contracts';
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

export type TagEvaluationDeps = TagEvaluationServiceDeps & { warnedNoLastDepositAts: boolean };

export function createTagEvaluationDeps(deps: TagEvaluationServiceDeps): TagEvaluationDeps {
  return { warnedNoLastDepositAts: false, ...deps };
}
