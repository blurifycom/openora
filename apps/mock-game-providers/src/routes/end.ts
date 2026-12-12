import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { problem } from '../http/errors.js';
import { ratioOf } from '../money.js';
import { computeWinOutcome } from '../providers.js';
import { findRound, faultsFor, type MockRound } from '../state.js';
import {
  authenticateOperator,
  matchesProviderScope,
  PROVIDER_VARIANTS,
  wrapPayload,
  type ProviderVariant,
} from '../variants.js';
import {
  applyLatency,
  nowSeconds,
  operatorView,
  providerSecret,
  readJson,
  requestId,
  resolveAmount,
  type RouteDeps,
} from './support.js';

const SettleBodySchema = z.object({
  externalRoundId: z.string().trim().min(1).max(100).optional(),
  amount: z.string().trim().min(1).max(31).optional(),
  isFinal: z.boolean().optional(),
});

const respondSettle = (
  deps: RouteDeps,
  variant: ProviderVariant,
  context: Context,
  round: MockRound,
  replayed: boolean,
): Response =>
  context.json(
    wrapPayload(variant, {
      payload: {
        provider: variant.id,
        externalRoundId: round.externalRoundId,
        status: round.status,
        currency: round.currency,
        betAmount: round.betAmount,
        winAmount: round.winAmount,
        multiplier: round.multiplier,
        isFinal: round.isFinal,
        replayed,
      },
      secret: providerSecret(deps, variant),
      token: null,
      page: null,
      requestId: requestId(),
    }),
  );

const handleEnd = async (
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
  if (faults.failEnd) {
    return problem(context, 'settlementFailed');
  }
  const parsed = SettleBodySchema.safeParse(await readJson(context));
  if (!parsed.success) {
    return problem(context, 'invalidPayload');
  }
  const body = parsed.data;
  if (body.isFinal === false) {
    return problem(context, 'invalidPayload');
  }
  const externalRoundId = context.req.param('externalRoundId') ?? body.externalRoundId;
  if (externalRoundId === undefined) {
    return problem(context, 'invalidPayload');
  }
  const round = findRound(deps.state, variant.id, externalRoundId);
  if (round === undefined) {
    return problem(context, 'unknownRound');
  }
  if (round.status === 'closed' && round.winAmount === null) {
    return problem(context, 'roundClosed');
  }
  if (round.winAmount !== null) {
    if (body.amount !== undefined) {
      const recorded = resolveAmount(round.currency, body.amount, faults.badAmountPrecision);
      if (recorded.status === 'invalid') {
        return problem(context, 'invalidPayload');
      }
      if (recorded.status === 'precision') {
        return problem(context, 'amountPrecision');
      }
      if (recorded.amount !== round.winAmount) {
        return problem(context, 'roundMismatch');
      }
    }
    return respondSettle(deps, variant, context, round, true);
  }
  const deterministic = computeWinOutcome({
    seed: deps.config.seed,
    providerId: round.providerId,
    externalRoundId: round.externalRoundId,
    currency: round.currency,
    betMinor: round.betMinor,
    rtpScaled: variant.rtpScaled,
  });
  let winAmount = deterministic.winAmount;
  let winMinor = deterministic.winMinor;
  let multiplier = deterministic.multiplier;
  if (body.amount !== undefined) {
    const resolved = resolveAmount(round.currency, body.amount, faults.badAmountPrecision);
    if (resolved.status === 'invalid') {
      return problem(context, 'invalidPayload');
    }
    if (resolved.status === 'precision') {
      return problem(context, 'amountPrecision');
    }
    if (resolved.amount !== deterministic.winAmount) {
      return problem(context, 'roundMismatch');
    }
    winAmount = resolved.amount;
    winMinor = resolved.minor;
    multiplier = ratioOf(resolved.minor, round.betMinor);
  }
  round.winAmount = winAmount;
  round.winMinor = winMinor;
  round.multiplier = multiplier;
  round.isFinal = true;
  round.status = 'closed';
  round.updatedAt = new Date().toISOString();
  deps.state.counters.roundsSettled += 1;
  return respondSettle(deps, variant, context, round, false);
};

export const registerEndRoutes = (app: Hono, deps: RouteDeps): void => {
  for (const variant of PROVIDER_VARIANTS) {
    app.post(variant.paths.end, (context) => handleEnd(deps, variant, context));
  }
};
