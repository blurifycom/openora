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

export type TagEvaluationDeps = {
  tag: TagDeps;
  rule: TagRuleDeps;
  walletReader: WalletReader;
  identityReader: IdentityReader;
  adminUserDirectory: AdminUserDirectory;
  jobQueue: JobQueueAdapter;
  withdrawalScreener: WithdrawalScreener | undefined;
  warnedNoLastDepositAts: boolean;
};

export function createTagEvaluationDeps(deps: TagEvaluationServiceDeps): TagEvaluationDeps {
  return {
    warnedNoLastDepositAts: false,
    tag: deps.tag,
    rule: deps.rule,
    walletReader: deps.walletReader,
    identityReader: deps.identityReader,
    adminUserDirectory: deps.adminUserDirectory,
    jobQueue: deps.jobQueue,
    withdrawalScreener: deps.withdrawalScreener,
  };
}
