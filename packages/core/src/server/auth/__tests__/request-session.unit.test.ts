import { describe, expect, it } from 'vitest';
import { resolveSessionChain, SessionResolverWire } from '../request-session.js';

const chain = (role: string | undefined) =>
  resolveSessionChain(
    () => ({
      sessions: { resolveSession: async () => ({ userId: 'u1', sessionId: 's1', role }) },
      idlePolicy: undefined,
      twoFactorPolicy: undefined,
      activity: undefined,
    }),
    new Headers(),
  );

describe('resolveSessionChain staff flag', () => {
  it.each(['admin', 'superadmin'])(
    'flags a %s session as staff without leaking the role',
    async (role) => {
      expect(await chain(role)).toEqual({ auth: { userId: 'u1', sessionId: 's1', staff: true } });
    },
  );

  it.each(['player', undefined])('leaves a session of role %s unflagged', async (role) => {
    expect(await chain(role)).toEqual({ auth: { userId: 'u1', sessionId: 's1' } });
  });
});

describe('SessionResolverWire output', () => {
  it('parses an answer without the staff field', () => {
    expect(SessionResolverWire.output.parse({ auth: { userId: 'u1', sessionId: 's1' } })).toEqual({
      auth: { userId: 'u1', sessionId: 's1' },
    });
  });

  it('carries the staff flag', () => {
    expect(
      SessionResolverWire.output.parse({ auth: { userId: 'u1', sessionId: 's1', staff: true } }),
    ).toEqual({ auth: { userId: 'u1', sessionId: 's1', staff: true } });
  });
});
