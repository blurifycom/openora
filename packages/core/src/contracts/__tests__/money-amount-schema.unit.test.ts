import { describe, expect, it } from 'vitest';
import {
  MONEY_AMOUNT_MALFORMED_MESSAGE,
  MONEY_AMOUNT_TOO_LARGE_MESSAGE,
  MoneyAmountSchema,
} from '../schemas/common.js';
import { WalletConfigSchema } from '../schemas/platform-config.js';

const messageOf = (input: string) => MoneyAmountSchema.safeParse(input).error?.issues[0]?.message;

describe('MoneyAmountSchema', () => {
  it('accepts the largest amount the ledger stores and ignores leading zeros', () => {
    expect(MoneyAmountSchema.safeParse('99999999999999999999.999999999999999999').success).toBe(
      true,
    );
    expect(MoneyAmountSchema.safeParse('000000000000000000000000001').success).toBe(true);
  });

  it('names an integer part of 21 digits or more as too large, with or without decimals', () => {
    expect(messageOf('100000000000000000000')).toBe(MONEY_AMOUNT_TOO_LARGE_MESSAGE);
    expect(messageOf('99999999999999999999999')).toBe(MONEY_AMOUNT_TOO_LARGE_MESSAGE);
    expect(messageOf('100000000000000000000.5')).toBe(MONEY_AMOUNT_TOO_LARGE_MESSAGE);
  });

  it('keeps the malformed message for everything else it refuses', () => {
    for (const input of ['', '12,5', '-1', '1e3', ' 5', '1.', '.5', '1.0000000000000000001']) {
      expect(messageOf(input)).toBe(MONEY_AMOUNT_MALFORMED_MESSAGE);
    }
  });
});

describe('wallet.manualAdjustmentApprovalThreshold', () => {
  it('is optional so an operator that sets nothing keeps immediate adjustments', () => {
    expect(WalletConfigSchema.parse({}).manualAdjustmentApprovalThreshold).toBeUndefined();
  });

  it('takes a decimal string and refuses a number or a malformed amount', () => {
    expect(
      WalletConfigSchema.parse({ manualAdjustmentApprovalThreshold: '1000.50' })
        .manualAdjustmentApprovalThreshold,
    ).toBe('1000.50');
    expect(WalletConfigSchema.safeParse({ manualAdjustmentApprovalThreshold: 1000 }).success).toBe(
      false,
    );
    expect(WalletConfigSchema.safeParse({ manualAdjustmentApprovalThreshold: '-1' }).success).toBe(
      false,
    );
  });
});
