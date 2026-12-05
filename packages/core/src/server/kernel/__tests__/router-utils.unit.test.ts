import { describe, expect, it } from 'vitest';
import {
  getSessionId,
  getUserId,
  parseInternalCallers,
  STAFF_ALLOWED,
  STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP,
} from '../router-utils.js';

describe('parseInternalCallers', () => {
  it.each([
    [undefined, []],
    ['', []],
    [' , ,, ', []],
    ['wallet', ['wallet']],
    ['wallet,casino', ['wallet', 'casino']],
    [' wallet , casino ', ['wallet', 'casino']],
    ['wallet,wallet', ['wallet']],
    ['wallet,,casino,', ['wallet', 'casino']],
  ])('parses %j', (raw, expected) => {
    expect([...parseInternalCallers(raw)]).toEqual(expected);
  });

  it('keeps names case sensitive so a different service name is not allowed', () => {
    const callers = parseInternalCallers('Wallet');
    expect(callers.has('wallet')).toBe(false);
  });

  it('does not split on spaces inside a name', () => {
    expect([...parseInternalCallers('wallet casino')]).toEqual(['wallet casino']);
  });
});

describe('resolveAuth staff gate', () => {
  const context = (auth: Record<string, unknown>) => ({ request: { headers: {} }, auth });

  it('passes a session without a staff field', () => {
    expect(getUserId(context({ userId: 'u1', sessionId: 's1' }))).toBe('u1');
  });

  it('refuses a staff session on a player route', () => {
    expect(() => getUserId(context({ userId: 'u1', staff: true }))).toThrow(
      expect.objectContaining({
        code: 'UNAUTHORIZED',
        data: { reason: 'staff_session_not_allowed' },
      }),
    );
  });

  it('passes a staff session on a route that allows staff', () => {
    expect(
      getSessionId(context({ userId: 'u1', sessionId: 's1', staff: true }), STAFF_ALLOWED),
    ).toBe('s1');
  });

  it('refuses a staff session before the two-factor setup check', () => {
    expect(() =>
      getUserId(context({ userId: 'u1', staff: true, twoFactorSetupRequired: true })),
    ).toThrow(expect.objectContaining({ data: { reason: 'staff_session_not_allowed' } }));
  });

  it('passes a staff session pending two-factor setup where both are allowed', () => {
    expect(
      getUserId(
        context({ userId: 'u1', staff: true, twoFactorSetupRequired: true }),
        STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP,
      ),
    ).toBe('u1');
  });
});
