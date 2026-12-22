import type { KycStatus, TagKey } from '@openora/core/contracts';

export type AutoApprovalDecision = {
  threshold: string;
  thresholdSource: 'per-player' | 'global';
  kycRequired: boolean;
  kycStatus: KycStatus | null;
  riskTagsEvaluated: TagKey[];
  effectiveExcludeTags: TagKey[];
  pivotAmount: string;
  pivotCurrency: string;
  dailyCapAmount: string | null;
  dailyCapCount: number | null;
  cumulativeAmountUsed: string | null;
  cumulativeCountUsed: number;
};

export type AutoApprovalGates = Pick<
  AutoApprovalDecision,
  | 'threshold'
  | 'thresholdSource'
  | 'kycRequired'
  | 'kycStatus'
  | 'riskTagsEvaluated'
  | 'effectiveExcludeTags'
  | 'pivotAmount'
  | 'pivotCurrency'
>;
