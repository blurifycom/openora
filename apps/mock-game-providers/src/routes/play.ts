import type { Context, Hono } from 'hono';
import { problem } from '../http/errors.js';
import { findRound, lookupSession } from '../state.js';
import { type RouteDeps } from './support.js';

const handlePlay = (deps: RouteDeps, context: Context): Response => {
  const token = context.req.query('token');
  if (token === undefined) {
    return problem(context, 'invalidPayload');
  }
  const lookup = lookupSession(deps.state, token, Date.now());
  if (lookup.status === 'unknown') {
    return problem(context, 'unknownSession');
  }
  if (lookup.status === 'expired') {
    return problem(context, 'sessionExpired');
  }
  const session = lookup.session;
  const round = findRound(deps.state, session.providerId, session.externalRoundId);
  const origin = new URL(context.req.url).origin;
  return context.json({
    provider: session.providerId,
    sessionToken: session.token,
    externalRoundId: session.externalRoundId,
    userId: session.userId,
    gameId: session.gameId,
    currency: session.currency,
    language: session.language,
    roundStatus: round?.status ?? 'unknown',
    expiresAt: new Date(session.expiresAt).toISOString(),
    playUrl: `${origin}/play?token=${session.token}`,
  });
};

export const registerPlayRoutes = (app: Hono, deps: RouteDeps): void => {
  app.get('/play', (context) => handlePlay(deps, context));
};
