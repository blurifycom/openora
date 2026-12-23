import { describe, expect, it } from 'vitest';
import {
  AutoWithdrawalConfigSchema,
  resolveAutoWithdrawalMinAddressAgeMs,
} from '../schemas/platform-config.js';

const HOUR_MS = 60 * 60 * 1000;

describe('autoWithdrawal.minAddressAgeHours', () => {
  it('is 24 hours when the operator sets nothing', () => {
    expect(resolveAutoWithdrawalMinAddressAgeMs(undefined)).toBe(24 * HOUR_MS);
    expect(resolveAutoWithdrawalMinAddressAgeMs(AutoWithdrawalConfigSchema.parse({}))).toBe(
      24 * HOUR_MS,
    );
  });

  it.each([0, 1, 72])('takes %i hours from the operator', (minAddressAgeHours) => {
    const config = AutoWithdrawalConfigSchema.parse({ minAddressAgeHours });
    expect(resolveAutoWithdrawalMinAddressAgeMs(config)).toBe(minAddressAgeHours * HOUR_MS);
  });

  it.each([-1, 1.5])('refuses %d', (minAddressAgeHours) => {
    expect(AutoWithdrawalConfigSchema.safeParse({ minAddressAgeHours }).success).toBe(false);
  });
});
