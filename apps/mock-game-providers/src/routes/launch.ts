import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { problem } from '../http/errors.js';
import { defaultStakeMinor, formatAmount } from '../money.js';
import { buildCatalogue, computeWinOutcome, findGame } from '../providers.js';
import {
  findRound,
  faultsFor,
  lookupSession,
  rememberRound,
  rememberSession,
  SESSION_TTL_MS,
  type MockRound,
  type MockSession,
} from '../state.js';
import {
  authenticateOperator,
  isSupportedCurrency,
  matchesProviderScope,
  PROVIDER_VARIANTS,
  wrapPayload,
  type ProviderVariant,
} from '../variants.js';
import {
  applyLatency,
  emitBet,
  emitWin,
  nowSeconds,
  operatorView,
  providerSecret,
  readJson,
  requestId,
  resolveAmount,
  type RouteDeps,
} from './support.js';

const LaunchBodySchema = z.object({
  userId: z.uuid(),
  gameId: z.uuid().optional(),
  currency: z.string().trim().min(3).max(10),
  amount: z.string().trim().min(1).max(31).optional(),
  externalRoundId: z.string().trim().min(1).max(100).optional(),
  language: z.string().trim().min(2).max(5).optional(),
});

const respondLaunch = (
  deps: RouteDeps,
  variant: ProviderVariant,
  context: Context,
  session: MockSession,
  replayed: boolean,
): Response => {
  const origin = new URL(context.req.url).origin;
  return context.json(
    wrapPayload(variant, {
      payload: {
        provider: variant.id,
        sessionToken: session.token,
        playUrl: `${origin}/play?token=${session.token}`,
        externalRoundId: session.externalRoundId,
        userId: session.userId,
        gameId: session.gameId,
        currency: session.currency,
        language: session.language,
        expiresAt: new Date(session.expiresAt).toISOString(),
        replayed,
      },
      secret: providerSecret(deps, variant),
      token: session.token,
      page: null,
      requestId: requestId(),
    }),
  );
};

const autoplayRound = (deps: RouteDeps, variant: ProviderVariant, round: MockRound): void => {
  const outcome = computeWinOutcome({
    seed: deps.config.seed,
    providerId: round.providerId,
    externalRoundId: round.externalRoundId,
    currency: round.currency,
    betMinor: round.betMinor,
    rtpScaled: variant.rtpScaled,
  });
  round.winAmount = outcome.winAmount;
  round.winMinor = outcome.winMinor;
  round.multiplier = outcome.multiplier;
  round.isFinal = true;
  round.status = 'won';
  emitBet(deps, round);
  emitWin(deps, round);
};

const handleLaunch = async (
  deps: RouteDeps,
  variant: ProviderVariant,
  context: Context,
): Promise<Response> => {
  const view = operatorView(context);
  if (
    authenticateOperator(variant, view, providerSecret(deps, variant), nowSeconds()) === 'denied'
  ) {
    return problem(context, 'operatorUnauthorized');
  }
  if (!matchesProviderScope(variant, { params: context.req.param(), query: view.query })) {
    return problem(context, 'providerMismatch');
  }
  const faults = faultsFor(deps.state, variant.id);
  await applyLatency(variant, faults);
  if (faults.failLaunch) {
    return problem(context, 'launchFailed');
  }
  const parsed = LaunchBodySchema.safeParse(await readJson(context));
  if (!parsed.success) {
    return problem(context, 'invalidPayload');
  }
  const body = parsed.data;
  const currency = body.currency;
  if (
    !isSupportedCurrency(currency) ||
    !variant.currencies.includes(currency) ||
    faults.rejectCurrency
  ) {
    return problem(context, 'currencyRejected');
  }
  const gameId = body.gameId ?? context.req.param('gameId');
  if (gameId === undefined) {
    return problem(context, 'invalidPayload');
  }
  const game = findGame(buildCatalogue(variant, deps.config.seed), gameId);
  if (game === undefined) {
    return problem(context, 'unknownGame');
  }
  const externalRoundId = body.externalRoundId ?? randomUUID();
  let betMinor = defaultStakeMinor(currency);
  if (body.amount !== undefined) {
    const stake = resolveAmount(currency, body.amount, faults.badAmountPrecision);
    if (stake.status === 'invalid') {
      return problem(context, 'invalidPayload');
    }
    if (stake.status === 'precision') {
      return problem(context, 'amountPrecision');
    }
    betMinor = stake.minor;
  }
  const existing = findRound(deps.state, variant.id, externalRoundId);
  if (existing !== undefined) {
    const lookup = lookupSession(deps.state, existing.sessionToken, Date.now());
    const matchesRound =
      lookup.status !== 'unknown' &&
      existing.userId === body.userId &&
      existing.gameId === gameId &&
      existing.currency === currency &&
      existing.betMinor === betMinor;
    if (!matchesRound) {
      return problem(context, 'roundMismatch');
    }
    return respondLaunch(deps, variant, context, lookup.session, true);
  }
  const now = Date.now();
  const token = randomUUID();
  const createdAt = new Date(now).toISOString();
  const session: MockSession = {
    token,
    providerId: variant.id,
    externalRoundId,
    userId: body.userId,
    gameId,
    currency,
    language: body.language ?? game.language,
    expiresAt: faults.staleToken ? now - 1000 : now + SESSION_TTL_MS,
    createdAt,
  };
  rememberSession(deps.state, session);
  const round: MockRound = {
    providerId: variant.id,
    externalRoundId,
    sessionToken: token,
    userId: session.userId,
    gameId,
    currency: session.currency,
    status: 'launched',
    betAmount: formatAmount(session.currency, betMinor),
    betMinor,
    winAmount: null,
    winMinor: null,
    multiplier: null,
    isFinal: false,
    betDelivered: false,
    winDelivered: false,
    reverseDelivered: false,
    createdAt,
    updatedAt: createdAt,
  };
  rememberRound(deps.state, round);
  if (deps.config.autoplay) {
    autoplayRound(deps, variant, round);
  }
  return respondLaunch(deps, variant, context, session, false);
};

export const registerLaunchRoutes = (app: Hono, deps: RouteDeps): void => {
  for (const variant of PROVIDER_VARIANTS) {
    app.post(variant.paths.launch, (context) => handleLaunch(deps, variant, context));
  }
};
