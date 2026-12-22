import { serializeRow } from '@openora/core/server';
import type { AdminWalletAsset } from '../../contract/index.js';
import type { WalletAssetRow } from '../../schema/index.js';

export function toWalletAssetDto(row: WalletAssetRow): AdminWalletAsset {
  return serializeRow(row, { dateFields: ['createdAt', 'updatedAt'], decimalFields: [] });
}
