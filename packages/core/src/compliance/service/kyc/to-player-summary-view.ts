import type {
  PlayerKycView,
  KycVerificationSummary,
  PlayerKycSummaryView,
} from '../../contract/index.js';

function toSummaryDto(dto: NonNullable<PlayerKycView['basic']['current']>): KycVerificationSummary {
  return {
    tier: dto.tier,
    status: dto.status,
    documentTypes: dto.documentTypes,
    exempt: dto.triggeredBy === 'exemption',
    submittedAt: dto.submittedAt,
    decidedAt: dto.decidedAt,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
  };
}

export function toPlayerSummaryView(view: PlayerKycView): PlayerKycSummaryView {
  const summarizeTier = (tier: PlayerKycView['basic']) => ({
    current: tier.current ? toSummaryDto(tier.current) : null,
    history: tier.history.map(toSummaryDto),
  });
  return {
    basic: summarizeTier(view.basic),
    advanced: summarizeTier(view.advanced),
  };
}
