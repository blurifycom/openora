import { describe, expect, it } from 'vitest';
import { MatchPercentSchema } from '../schemas/promo.js';

describe('MatchPercentSchema', () => {
  it.each(['0.01', '100', '100.01', '250', '99999999.99'])('accepts %s', (value) => {
    expect(MatchPercentSchema.safeParse(value).success).toBe(true);
  });

  it.each(['', '0', '0.00', '-50', '150.001', '100000000', '1e3'])('rejects %j', (value) => {
    expect(MatchPercentSchema.safeParse(value).success).toBe(false);
  });
});
