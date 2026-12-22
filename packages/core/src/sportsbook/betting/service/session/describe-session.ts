import { eq } from 'drizzle-orm';
import {
  type SportsbookSessionArgs,
  type SportsbookSessionOutcome,
  SportsbookSessionArgsSchema,
  UuidSchema,
  LedgerProjectionStaleError,
} from '@openora/core/contracts';
import { sportsbookSession } from '../../schema/index.js';
import { isLiveSession } from '../shared/is-live-session.js';
import { isPlayerRestricted } from '../shared/is-player-restricted.js';
import type { SportsbookSessionDeps } from './session.types.js';

export async function describeSession(
  deps: SportsbookSessionDeps,
  args: SportsbookSessionArgs,
): Promise<SportsbookSessionOutcome> {
  const parsed = SportsbookSessionArgsSchema.safeParse(args);
  const sessionId = UuidSchema.safeParse(args.sessionId);
  if (!parsed.success || !sessionId.success) {
    return { status: 'refused', reason: 'session_invalid' };
  }
  const { provider } = parsed.data;
  const [session] = await deps.drizzle.db
    .select()
    .from(sportsbookSession)
    .where(eq(sportsbookSession.id, sessionId.data));
  if (!isLiveSession(session, provider)) {
    return { status: 'refused', reason: 'session_invalid' };
  }
  const refusal = await deps.playEligibility.checkPlay(session.userId).catch((err: unknown) => {
    if (err instanceof LedgerProjectionStaleError) {
      return 'session_invalid' as const;
    }
    throw err;
  });
  if (refusal) {
    return { status: 'refused', reason: refusal };
  }
  const browseOnly = await isPlayerRestricted(deps.drizzle.db, session.userId);
  const { balances } = await deps.walletReader.getBalances(session.userId);
  return {
    status: 'ok',
    userId: session.userId,
    currency: session.currency,
    countryCode: session.countryCode,
    expiresAt: session.expiresAt.toISOString(),
    balance: balances.find((b) => b.currency === session.currency)?.balance ?? '0',
    browseOnly,
  };
}
