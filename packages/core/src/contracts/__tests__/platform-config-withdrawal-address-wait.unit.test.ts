import { describe, expect, it } from 'vitest';
import { WalletConfigSchema, resolveWithdrawalAddressWaitMs } from '../schemas/platform-config.js';

const HOUR_MS = 60 * 60 * 1000;

describe('wallet.withdrawalAddressWaitHours', () => {
  it('waits 24 hours when the operator sets nothing', () => {
    expect(resolveWithdrawalAddressWaitMs(undefined)).toBe(24 * HOUR_MS);
    expect(resolveWithdrawalAddressWaitMs(WalletConfigSchema.parse({}))).toBe(24 * HOUR_MS);
  });

  it('makes a saved address usable at once when set to 0', () => {
    const config = WalletConfigSchema.parse({ withdrawalAddressWaitHours: 0 });
    expect(resolveWithdrawalAddressWaitMs(config)).toBe(0);
  });

  it('takes the operator wait in hours', () => {
    const config = WalletConfigSchema.parse({ withdrawalAddressWaitHours: 72 });
    expect(resolveWithdrawalAddressWaitMs(config)).toBe(72 * HOUR_MS);
  });

  it('refuses a negative or fractional wait', () => {
    expect(WalletConfigSchema.safeParse({ withdrawalAddressWaitHours: -1 }).success).toBe(false);
    expect(WalletConfigSchema.safeParse({ withdrawalAddressWaitHours: 1.5 }).success).toBe(false);
  });
});
