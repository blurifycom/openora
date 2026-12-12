import type { SupportedCurrency } from './money.js';
import { DEFAULT_FAULTS, PROVIDER_IDS, type FaultProfile, type ProviderId } from './variants.js';

export const SESSION_TTL_MS = 30 * 60 * 1000;

export const ROUND_STATUSES = ['launched', 'bet', 'won', 'closed'] as const;
export type RoundStatus = (typeof ROUND_STATUSES)[number];

export const CALLBACK_OPERATIONS = ['bet', 'win', 'reverse'] as const;
export type CallbackOperation = (typeof CALLBACK_OPERATIONS)[number];

export const DELIVERY_OUTCOMES = ['pending', 'delivered', 'rejected', 'failed'] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

export type MockSession = {
  readonly token: string;
  readonly providerId: ProviderId;
  readonly externalRoundId: string;
  readonly userId: string;
  readonly gameId: string;
  readonly currency: SupportedCurrency;
  readonly language: string;
  readonly expiresAt: number;
  readonly createdAt: string;
};

export type MockRound = {
  readonly providerId: ProviderId;
  readonly externalRoundId: string;
  readonly sessionToken: string;
  readonly userId: string;
  readonly gameId: string;
  readonly currency: SupportedCurrency;
  status: RoundStatus;
  betAmount: string;
  betMinor: bigint;
  winAmount: string | null;
  winMinor: bigint | null;
  multiplier: string | null;
  isFinal: boolean;
  betDelivered: boolean;
  winDelivered: boolean;
  reverseDelivered: boolean;
  readonly createdAt: string;
  updatedAt: string;
};

export type CallbackRecord = {
  readonly id: string;
  readonly providerId: ProviderId;
  readonly operation: CallbackOperation;
  readonly externalRoundId: string;
  readonly idempotencyKey: string;
  attempts: number;
  outcome: DeliveryOutcome;
  lastStatus: number | null;
  lastError: string | null;
  readonly createdAt: string;
  endedAt: string | null;
};

export type MockCounters = {
  sessionsCreated: number;
  sessionsEvicted: number;
  roundsEvicted: number;
  callbacksEvicted: number;
  failuresEvicted: number;
  callbacksDispatched: number;
  callbacksDelivered: number;
  callbacksRejected: number;
  callbacksFailed: number;
  roundsSettled: number;
};

export type MockState = {
  readonly startedAt: string;
  readonly maxRounds: number;
  readonly sessions: Map<string, MockSession>;
  readonly rounds: Map<string, MockRound>;
  readonly callbacks: Map<string, CallbackRecord>;
  readonly failures: Map<string, CallbackRecord>;
  readonly faults: Map<ProviderId, FaultProfile>;
  counters: MockCounters;
  readonly sequence: { value: number };
};

export const createCounters = (): MockCounters => ({
  sessionsCreated: 0,
  sessionsEvicted: 0,
  roundsEvicted: 0,
  callbacksEvicted: 0,
  failuresEvicted: 0,
  callbacksDispatched: 0,
  callbacksDelivered: 0,
  callbacksRejected: 0,
  callbacksFailed: 0,
  roundsSettled: 0,
});

export const createMockState = (options: { readonly maxRounds: number }): MockState => {
  const faults = new Map<ProviderId, FaultProfile>();
  for (const providerId of PROVIDER_IDS) {
    faults.set(providerId, DEFAULT_FAULTS);
  }
  return {
    startedAt: new Date().toISOString(),
    maxRounds: options.maxRounds,
    sessions: new Map<string, MockSession>(),
    rounds: new Map<string, MockRound>(),
    callbacks: new Map<string, CallbackRecord>(),
    failures: new Map<string, CallbackRecord>(),
    faults,
    counters: createCounters(),
    sequence: { value: 0 },
  };
};

export const nextSequence = (state: MockState): number => {
  state.sequence.value += 1;
  return state.sequence.value;
};

export const roundKey = (providerId: ProviderId, externalRoundId: string): string =>
  `${providerId}:${externalRoundId}`;

const evictIfNeeded = <T>(store: Map<string, T>, maxRounds: number): number => {
  if (store.size < maxRounds) {
    return 0;
  }
  const oldest = store.keys().next();
  if (!oldest.done) {
    store.delete(oldest.value);
    return 1;
  }
  return 0;
};

export const rememberSession = (state: MockState, session: MockSession): void => {
  state.counters.sessionsEvicted += evictIfNeeded(state.sessions, state.maxRounds);
  state.sessions.set(session.token, session);
  state.counters.sessionsCreated += 1;
};

export type SessionLookup =
  | { readonly status: 'ok'; readonly session: MockSession }
  | { readonly status: 'expired'; readonly session: MockSession }
  | { readonly status: 'unknown' };

export const lookupSession = (state: MockState, token: string, now: number): SessionLookup => {
  const session = state.sessions.get(token);
  if (session === undefined) {
    return { status: 'unknown' };
  }
  return session.expiresAt <= now ? { status: 'expired', session } : { status: 'ok', session };
};

export const rememberRound = (state: MockState, round: MockRound): void => {
  state.counters.roundsEvicted += evictIfNeeded(state.rounds, state.maxRounds);
  state.rounds.set(roundKey(round.providerId, round.externalRoundId), round);
};

export const findRound = (
  state: MockState,
  providerId: ProviderId,
  externalRoundId: string,
): MockRound | undefined => state.rounds.get(roundKey(providerId, externalRoundId));

export const startCallback = (state: MockState, record: CallbackRecord): void => {
  state.counters.callbacksEvicted += evictIfNeeded(state.callbacks, state.maxRounds);
  state.callbacks.set(record.id, record);
  state.counters.callbacksDispatched += 1;
};

export const endCallback = (state: MockState, record: CallbackRecord): void => {
  record.endedAt = new Date().toISOString();
  if (record.outcome === 'delivered') {
    state.counters.callbacksDelivered += 1;
    return;
  }
  if (record.outcome === 'rejected') {
    state.counters.callbacksRejected += 1;
  } else if (record.outcome === 'failed') {
    state.counters.callbacksFailed += 1;
  }
  state.counters.failuresEvicted += evictIfNeeded(state.failures, state.maxRounds);
  state.failures.set(record.id, record);
};

export const faultsFor = (state: MockState, providerId: ProviderId): FaultProfile =>
  state.faults.get(providerId) ?? DEFAULT_FAULTS;

export const setFaults = (
  state: MockState,
  providerId: ProviderId,
  profile: FaultProfile,
): void => {
  state.faults.set(providerId, profile);
};

export const resetFaults = (state: MockState, providerId?: ProviderId): void => {
  const targets = providerId === undefined ? PROVIDER_IDS : [providerId];
  for (const target of targets) {
    state.faults.set(target, DEFAULT_FAULTS);
  }
};

export const resetState = (state: MockState): void => {
  state.sessions.clear();
  state.rounds.clear();
  state.callbacks.clear();
  state.failures.clear();
  state.counters = createCounters();
  state.sequence.value = 0;
  resetFaults(state);
};
