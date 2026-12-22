import { normalizeKycStatus } from '@openora/core/contracts';
import type { PlayerKycView } from '../../contract/index.js';

export function toStandingVerification(dto: NonNullable<PlayerKycView['basic']['current']>) {
  return {
    status: normalizeKycStatus(dto.status),
    provider: dto.provider,
    documentTypes: dto.documentTypes,
    triggeredBy: dto.triggeredBy,
    decidedAt: dto.decidedAt,
    createdAt: dto.createdAt,
  };
}
