import { serializeRow } from '@openora/core/server';
import type { WalletAsset } from '../../contract/index.js';
import type { WalletAssetRow } from '../../schema/index.js';

export function toWalletAssetDto(row: WalletAssetRow): WalletAsset {
  return serializeRow(row, { dateFields: ['createdAt', 'updatedAt'], decimalFields: [] });
}
