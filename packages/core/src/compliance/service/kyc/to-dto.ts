import { serializeRow } from '@openora/core/server';
import type { KycVerification } from '../../schema/index.js';

export function toDto(row: KycVerification) {
  return serializeRow(row, {
    dateFields: ['submittedAt', 'decidedAt', 'createdAt', 'updatedAt'],
  });
}
