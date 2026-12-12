import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { toDeliveryLogEntry } from '../callbacks.js';
import { problem } from '../http/errors.js';
import { ratioOf } from '../money.js';
import { computeWinOutcome } from '../providers.js';
import {
  findRound,
  faultsFor,
  lookupSession,
  resetFaults,
  resetState,
  setFaults,
  type MockRound,
} from '../state.js';
import {
  applyFaultPatch,
  FaultPatchSchema,
  isProviderId,
  PROVIDER_IDS,
  PROVIDER_VARIANTS,
  providerVariant,
  rtpOf,
  type ProviderVariant,
} from '../variants.js';
import {
  adminAuthorized,
  emitBet,
  emitReverse,
  emitWin,
  readJson,
  resolveAmount,
  type RouteDeps,
} from './support.js';

const DriveBodySchema = z.object({
  amount: z.string().trim().min(1).max(31).optional(),
  isFinal: z.boolean().optional(),
});

const FAULTS_PATH = '/admin/providers/:provider/faults';

const resolveVariant = (context: Context): ProviderVariant | null => {
  const raw = context.req.param('provider');
  if (raw === undefined || !isProviderId(raw)) {
    return null;
  }
  return providerVariant(raw);
};

const roundSummary = (round: MockRound): Record<string, unknown> => ({
  provider: round.providerId,
  externalRoundId: round.externalRoundId,
  status: round.status,
  currency: round.currency,
  betAmount: round.betAmount,
  winAmount: round.winAmount,
  multiplier: round.multiplier,
  isFinal: round.isFinal,
  betDelivered: round.betDelivered,
  winDelivered: round.winDelivered,
  reverseDelivered: round.reverseDelivered,
  updatedAt: round.updatedAt,
});

const countWhere = <T>(entries: Iterable<T>, predicate: (item: T) => boolean): number => {
  let count = 0;
  for (const entry of entries) {
    if (predicate(entry)) {
      count += 1;
    }
  }
  return count;
};

const providersOverview = (deps: RouteDeps, context: Context): Response =>
  context.json({
    providers: PROVIDER_VARIANTS.map((variant) => ({
      id: variant.id,
      rtp: rtpOf(variant),
      gameCount: variant.gameCount,
      currencies: variant.currencies,
      languages: variant.languages,
      authScheme: variant.authScheme,
      signatureScheme: variant.signatureScheme,
      envelope: variant.envelope,
      pagination: variant.pagination,
      reportFormat: variant.reportFormat,
      roundIdSource: variant.roundIdSource,
      paths: variant.paths,
      secretEnvVar: variant.secretEnvVar,
      baseLatencyMs: variant.baseLatencyMs,
      faults: faultsFor(deps.state, variant.id),
    })),
  });

const stateOverview = (deps: RouteDeps, context: Context): Response => {
  const { state } = deps;
  return context.json({
    startedAt: state.startedAt,
    uptimeMs: Date.now() - Date.parse(state.startedAt),
    maxRounds: state.maxRounds,
    sessions: state.sessions.size,
    rounds: state.rounds.size,
    callbacks: state.callbacks.size,
    failures: state.failures.size,
    pendingDeliveries: deps.dispatcher.pending(),
    counters: state.counters,
    providers: PROVIDER_VARIANTS.map((variant) => ({
      id: variant.id,
      faults: faultsFor(state, variant.id),
      sessions: countWhere(state.sessions.values(), (session) => session.providerId === variant.id),
      rounds: countWhere(state.rounds.values(), (round) => round.providerId === variant.id),
      callbacks: countWhere(state.callbacks.values(), (record) => record.providerId === variant.id),
    })),
  });
};

const failuresResponse = (deps: RouteDeps, context: Context): Response => {
  const records = [...deps.state.failures.values()];
  return context.json({
    count: records.length,
    failures: records.slice(-100).map((record) => toDeliveryLogEntry(record)),
  });
};

const callbacksResponse = (deps: RouteDeps, context: Context): Response => {
  const records = [...deps.state.callbacks.values()];
  return context.json({
    count: records.length,
    callbacks: records.slice(-100).map((record) => toDeliveryLogEntry(record)),
  });
};

const handleFaultsPatch = async (deps: RouteDeps, context: Context): Promise<Response> => {
  const variant = resolveVariant(context);
  if (variant === null) {
    return problem(context, 'unknownRoute');
  }
  const parsed = FaultPatchSchema.safeParse(await readJson(context));
  if (!parsed.success) {
    return problem(context, 'invalidPayload');
  }
  setFaults(
    deps.state,
    variant.id,
    applyFaultPatch(faultsFor(deps.state, variant.id), parsed.data),
  );
  return context.json({ provider: variant.id, faults: faultsFor(deps.state, variant.id) });
};

const handleFaultsReset = (deps: RouteDeps, context: Context): Response => {
  const variant = resolveVariant(context);
  if (variant === null) {
    return problem(context, 'unknownRoute');
  }
  resetFaults(deps.state, variant.id);
  return context.json({ provider: variant.id, faults: faultsFor(deps.state, variant.id) });
};

const handleDriveBet = async (
  deps: RouteDeps,
  context: Context,
  variant: ProviderVariant,
  round: MockRound,
  amount: string | undefined,
): Promise<Response> => {
  if (round.betDelivered) {
    return context.json({ provider: variant.id, replayed: true, round: roundSummary(round) });
  }
  if (round.status === 'closed') {
    return problem(context, 'roundClosed');
  }
  const faults = faultsFor(deps.state, variant.id);
  const resolved =
    amount === undefined
      ? { status: 'ok' as const, minor: round.betMinor, amount: round.betAmount }
      : resolveAmount(round.currency, amount, faults.badAmountPrecision);
  if (resolved.status === 'invalid') {
    return problem(context, 'invalidPayload');
  }
  if (resolved.status === 'precision') {
    return problem(context, 'amountPrecision');
  }
  round.betAmount = resolved.amount;
  round.betMinor = resolved.minor;
  round.status = 'bet';
  round.updatedAt = new Date().toISOString();
  emitBet(deps, round);
  return context.json({ provider: variant.id, replayed: false, round: roundSummary(round) });
};

const handleDriveWin = async (
  deps: RouteDeps,
  context: Context,
  variant: ProviderVariant,
  round: MockRound,
  amount: string | undefined,
  isFinal: boolean | undefined,
): Promise<Response> => {
  if (round.winDelivered) {
    return context.json({ provider: variant.id, replayed: true, round: roundSummary(round) });
  }
  if (round.status === 'closed') {
    return problem(context, 'roundClosed');
  }
  const faults = faultsFor(deps.state, variant.id);
  const deterministic = computeWinOutcome({
    seed: deps.config.seed,
    providerId: round.providerId,
    externalRoundId: round.externalRoundId,
    currency: round.currency,
    betMinor: round.betMinor,
    rtpScaled: variant.rtpScaled,
  });
  const resolved =
    amount === undefined
      ? { status: 'ok' as const, minor: deterministic.winMinor, amount: deterministic.winAmount }
      : resolveAmount(round.currency, amount, faults.badAmountPrecision);
  if (resolved.status === 'invalid') {
    return problem(context, 'invalidPayload');
  }
  if (resolved.status === 'precision') {
    return problem(context, 'amountPrecision');
  }
  round.winAmount = resolved.amount;
  round.winMinor = resolved.minor;
  round.multiplier =
    amount === undefined ? deterministic.multiplier : ratioOf(resolved.minor, round.betMinor);
  round.isFinal = isFinal ?? true;
  round.status = round.isFinal ? 'closed' : 'won';
  round.updatedAt = new Date().toISOString();
  deps.state.counters.roundsSettled += 1;
  if (faults.outOfOrder) {
    emitWin(deps, round);
    emitBet(deps, round);
  } else {
    emitBet(deps, round);
    emitWin(deps, round);
  }
  return context.json({ provider: variant.id, replayed: false, round: roundSummary(round) });
};

const handleDrive = async (
  deps: RouteDeps,
  context: Context,
  action: 'bet' | 'win' | 'rollback' | 'close',
): Promise<Response> => {
  const variant = resolveVariant(context);
  if (variant === null) {
    return problem(context, 'unknownRoute');
  }
  const token = context.req.param('token');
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
  if (lookup.session.providerId !== variant.id) {
    return problem(context, 'providerMismatch');
  }
  const round = findRound(deps.state, lookup.session.providerId, lookup.session.externalRoundId);
  if (round === undefined) {
    return problem(context, 'unknownRound');
  }
  const parsed = DriveBodySchema.safeParse(await readJson(context));
  if (!parsed.success) {
    return problem(context, 'invalidPayload');
  }
  const body = parsed.data;

  if (action === 'bet') {
    return handleDriveBet(deps, context, variant, round, body.amount);
  }
  if (action === 'win') {
    return handleDriveWin(deps, context, variant, round, body.amount, body.isFinal);
  }
  if (action === 'rollback') {
    if (round.reverseDelivered) {
      return context.json({ provider: variant.id, replayed: true, round: roundSummary(round) });
    }
    round.status = 'bet';
    round.winDelivered = false;
    round.winAmount = null;
    round.winMinor = null;
    round.multiplier = null;
    round.isFinal = false;
    round.updatedAt = new Date().toISOString();
    emitReverse(deps, round);
    return context.json({ provider: variant.id, replayed: false, round: roundSummary(round) });
  }

  round.status = 'closed';
  round.isFinal = true;
  round.updatedAt = new Date().toISOString();
  return context.json({ provider: variant.id, replayed: false, round: roundSummary(round) });
};

const handleGlobalFaultsReset = (deps: RouteDeps, context: Context): Response => {
  resetFaults(deps.state);
  return context.json({
    faults: PROVIDER_IDS.map((providerId) => ({
      provider: providerId,
      faults: faultsFor(deps.state, providerId),
    })),
  });
};

const handleStateReset = (deps: RouteDeps, context: Context): Response => {
  resetState(deps.state);
  return context.json({ reset: true, providers: PROVIDER_IDS.length });
};

export const registerAdminRoutes = (app: Hono, deps: RouteDeps): void => {
  const guard = (context: Context): Response | null =>
    adminAuthorized(deps, context) ? null : problem(context, 'adminUnauthorized');

  app.get('/admin/providers', (context) => guard(context) ?? providersOverview(deps, context));
  app.get('/admin/state', (context) => guard(context) ?? stateOverview(deps, context));
  app.get('/admin/failures', (context) => guard(context) ?? failuresResponse(deps, context));
  app.get('/admin/callbacks', (context) => guard(context) ?? callbacksResponse(deps, context));
  app.post('/admin/reset', (context) => guard(context) ?? handleStateReset(deps, context));
  app.post(
    '/admin/faults/reset',
    (context) => guard(context) ?? handleGlobalFaultsReset(deps, context),
  );
  app.post(FAULTS_PATH, (context) => guard(context) ?? handleFaultsPatch(deps, context));
  app.delete(FAULTS_PATH, (context) => guard(context) ?? handleFaultsReset(deps, context));
  app.post(
    '/admin/providers/:provider/reset',
    (context) => guard(context) ?? handleFaultsReset(deps, context),
  );
  app.post(
    '/admin/providers/:provider/sessions/:token/bet',
    (context) => guard(context) ?? handleDrive(deps, context, 'bet'),
  );
  app.post(
    '/admin/providers/:provider/sessions/:token/win',
    (context) => guard(context) ?? handleDrive(deps, context, 'win'),
  );
  app.post(
    '/admin/providers/:provider/sessions/:token/rollback',
    (context) => guard(context) ?? handleDrive(deps, context, 'rollback'),
  );
  app.post(
    '/admin/providers/:provider/sessions/:token/close',
    (context) => guard(context) ?? handleDrive(deps, context, 'close'),
  );
};
