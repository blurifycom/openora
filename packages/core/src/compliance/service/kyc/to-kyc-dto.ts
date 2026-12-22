import { serializeRow } from '@openora/core/server';
import type { KycVerificationRow } from '../../schema/index.js';

export function toKycDto(row: KycVerificationRow) {
  return serializeRow(row, {
    dateFields: ['submittedAt', 'decidedAt', 'createdAt', 'updatedAt'],
  });
}
