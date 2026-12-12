import { randomUUID } from 'node:crypto';
import {
  LedgerV1BetArgsSchema,
  LedgerV1ReverseArgsSchema,
  LedgerV1WinArgsSchema,
} from '@openora/core/contracts';
import type { MockProvidersConfig } from './config.js';
import type { Logger } from './logger.js';
import type { SupportedCurrency } from './money.js';
import { signDelivery, type SignedDelivery, type SignatureSchemeId } from './signatures.js';
import {
  endCallback,
  faultsFor,
  nextSequence,
  startCallback,
  type CallbackOperation,
  type CallbackRecord,
  type DeliveryOutcome,
  type MockState,
} from './state.js';
import { providerVariant, type FaultProfile, type ProviderId } from './variants.js';

const BACKOFF_MS = [100, 300, 900, 2700, 8100] as const;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const backoffFor = (attempt: number): number =>
  BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)] ?? 8100;

const isRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === 'object' && input !== null && !Array.isArray(input);

const errorName = (error: unknown): string =>
  error instanceof Error ? `${error.name}:${error.message}` : 'unknown_error';

export type RoundPayloadInput = {
  readonly providerId: ProviderId;
  readonly externalRoundId: string;
  readonly userId: string;
  readonly gameId: string;
  readonly currency: SupportedCurrency;
};

export const betPayload = (
  input: RoundPayloadInput & { readonly amount: string },
): Record<string, unknown> => ({
  providerName: input.providerId,
  providerRefId: `${input.externalRoundId}:bet`,
  userId: input.userId,
  gameId: input.gameId,
  externalRoundId: input.externalRoundId,
  currency: input.currency,
  amount: input.amount,
});

export const winPayload = (
  input: RoundPayloadInput & { readonly amount: string; readonly isFinal: boolean },
): Record<string, unknown> => ({
  providerName: input.providerId,
  providerRefId: `${input.externalRoundId}:win`,
  userId: input.userId,
  gameId: input.gameId,
  externalRoundId: input.externalRoundId,
  currency: input.currency,
  amount: input.amount,
  isFinal: input.isFinal,
});

export const reversePayload = (
  input: RoundPayloadInput & { readonly targetRefId: string },
): Record<string, unknown> => ({
  providerName: input.providerId,
  providerRefId: `${input.externalRoundId}:reverse`,
  userId: input.userId,
  gameId: input.gameId,
  targetRefId: input.targetRefId,
  externalRoundId: input.externalRoundId,
});

export const validateCallbackPayload = (
  operation: CallbackOperation,
  payload: Record<string, unknown>,
): boolean => {
  switch (operation) {
    case 'bet':
      return LedgerV1BetArgsSchema.safeParse(payload).success;
    case 'win':
      return LedgerV1WinArgsSchema.safeParse(payload).success;
    case 'reverse':
      return LedgerV1ReverseArgsSchema.safeParse(payload).success;
  }
};

export type CallbackEvent = {
  readonly providerId: ProviderId;
  readonly operation: CallbackOperation;
  readonly externalRoundId: string;
  readonly payload: Record<string, unknown>;
};

export type CallbackDispatcher = {
  readonly dispatch: (event: CallbackEvent) => void;
  readonly flush: () => Promise<void>;
  readonly pending: () => number;
};

export type CallbackDeps = {
  readonly config: MockProvidersConfig;
  readonly state: MockState;
  readonly logger: Logger;
};

const SIGNATURE_HEADERS = [
  'x-signature',
  'x-hub-signature-256',
  'x-digest',
  'x-callback-token',
  'x-sig',
  'x-checksum',
  'x-auth-signature',
] as const;

const flipText = (value: string): string => `${value.startsWith('a') ? 'b' : 'a'}${value.slice(1)}`;

const corruptSignature = (scheme: SignatureSchemeId, signed: SignedDelivery): SignedDelivery => {
  if (scheme === 'hmac-sha256-body-field') {
    const parsed: unknown = JSON.parse(signed.body);
    if (isRecord(parsed) && typeof parsed['signature'] === 'string') {
      return {
        ...signed,
        body: JSON.stringify({ ...parsed, signature: flipText(parsed['signature']) }),
      };
    }
    return signed;
  }
  if (scheme === 'hmac-sha256-request-line-query') {
    const signature = signed.query['sig'];
    if (signature === undefined) {
      return signed;
    }
    return { ...signed, query: { ...signed.query, sig: flipText(signature) } };
  }
  for (const name of SIGNATURE_HEADERS) {
    const value = signed.headers[name];
    if (value === undefined) {
      continue;
    }
    const corrupted =
      name === 'x-hub-signature-256'
        ? `sha256=${flipText(value.slice('sha256='.length))}`
        : flipText(value);
    return { ...signed, headers: { ...signed.headers, [name]: corrupted } };
  }
  return signed;
};

const callbackBaseUrl = (config: MockProvidersConfig, providerId: ProviderId): string => {
  const base = config.operatorCallbackUrl.replace(/\/+$/, '');
  return `${base}/${providerId}`;
};

const causeCode = (cause: unknown): string | null => {
  if (typeof cause !== 'object' || cause === null) {
    return null;
  }
  const record = cause as Record<string, unknown>;
  const code = record['code'];
  if (typeof code === 'string') {
    return code;
  }
  const errors = record['errors'];
  if (Array.isArray(errors)) {
    for (const nested of errors) {
      const nestedCode = causeCode(nested);
      if (nestedCode !== null) {
        return nestedCode;
      }
    }
  }
  return null;
};

const classifyFailure = (error: unknown): string => {
  const name = error instanceof Error ? error.name : 'unknown';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return 'timeout';
  }
  const code = error instanceof Error ? causeCode(error.cause) : null;
  return code === null ? 'network_error' : `network_error:${code}`;
};

const deliverEvent = async (deps: CallbackDeps, event: CallbackEvent): Promise<void> => {
  if (!validateCallbackPayload(event.operation, event.payload)) {
    deps.logger.error('callback_payload_invalid', {
      provider: event.providerId,
      operation: event.operation,
    });
    return;
  }
  const variant = providerVariant(event.providerId);
  const secret = deps.config.providerSecrets[event.providerId];
  const faults = faultsFor(deps.state, event.providerId);
  const idempotencyKey = `${event.providerId}:${event.externalRoundId}:${event.operation}`;
  const record: CallbackRecord = {
    id: `${idempotencyKey}:${nextSequence(deps.state)}`,
    providerId: event.providerId,
    operation: event.operation,
    externalRoundId: event.externalRoundId,
    idempotencyKey,
    attempts: 0,
    outcome: 'pending',
    lastStatus: null,
    lastError: null,
    createdAt: new Date().toISOString(),
    endedAt: null,
  };
  startCallback(deps.state, record);
  await deliverAttempts(deps, event, variant.signatureScheme, secret, faults, record);
  endCallback(deps.state, record);
  deps.logger.info('callback_delivery', {
    delivery: record.id,
    provider: event.providerId,
    operation: event.operation,
    attempts: record.attempts,
    outcome: record.outcome,
  });
};

const deliverAttempts = async (
  deps: CallbackDeps,
  event: CallbackEvent,
  scheme: SignatureSchemeId,
  secret: string,
  faults: FaultProfile,
  record: CallbackRecord,
): Promise<void> => {
  const maxAttempts = deps.config.callbackMaxAttempts;
  record.outcome = 'failed';
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    record.attempts = attempt;
    const delivered = await attemptDelivery(deps, event, scheme, secret, faults, record);
    if (delivered === 'settled') {
      return;
    }
    if (attempt < maxAttempts) {
      await sleep(backoffFor(attempt));
    }
  }
};

const attemptDelivery = async (
  deps: CallbackDeps,
  event: CallbackEvent,
  scheme: SignatureSchemeId,
  secret: string,
  faults: FaultProfile,
  record: CallbackRecord,
): Promise<'settled' | 'retry'> => {
  if (faults.callbackTimeout) {
    record.lastStatus = null;
    record.lastError = 'timeout';
    record.outcome = 'failed';
    return 'retry';
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const url = new URL(callbackBaseUrl(deps.config, event.providerId));
  const signed = signDelivery({
    scheme,
    secret,
    providerId: event.providerId,
    method: 'POST',
    path: url.pathname,
    timestamp,
    nonce: randomUUID(),
    externalRoundId: event.externalRoundId,
    payload: event.payload,
  });
  const corrupted = faults.badSignature ? corruptSignature(scheme, signed) : signed;
  for (const [key, value] of Object.entries(corrupted.query)) {
    url.searchParams.set(key, value);
  }
  try {
    const response = await fetch(url.toString(), {
      method: 'POST',
      headers: {
        ...corrupted.headers,
        'x-idempotency-key': record.idempotencyKey,
      },
      body: corrupted.body,
      signal: AbortSignal.timeout(deps.config.callbackTimeoutMs),
    });
    record.lastStatus = response.status;
    if (response.ok) {
      record.outcome = 'delivered';
      record.lastError = null;
      return 'settled';
    }
    record.lastError = `http_${response.status}`;
    if (response.status >= 400 && response.status < 500) {
      record.outcome = 'rejected';
      return 'settled';
    }
    record.outcome = 'failed';
    return 'retry';
  } catch (error) {
    record.lastStatus = null;
    record.lastError = classifyFailure(error);
    record.outcome = 'failed';
    return 'retry';
  }
};

export const createCallbackDispatcher = (deps: CallbackDeps): CallbackDispatcher => {
  const inFlight = new Set<Promise<void>>();
  const track = (task: Promise<void>): void => {
    inFlight.add(task);
    void task.finally(() => {
      inFlight.delete(task);
    });
  };
  const dispatch = (event: CallbackEvent): void => {
    const faults = faultsFor(deps.state, event.providerId);
    const deliveries = faults.duplicateCallback ? 2 : 1;
    for (let delivery = 0; delivery < deliveries; delivery += 1) {
      track(
        deliverEvent(deps, event).catch((error: unknown) => {
          deps.logger.error('callback_dispatch_failed', {
            provider: event.providerId,
            operation: event.operation,
            cause: errorName(error),
          });
        }),
      );
    }
  };
  const flush = async (): Promise<void> => {
    while (inFlight.size > 0) {
      await Promise.all(inFlight);
    }
  };
  return { dispatch, flush, pending: () => inFlight.size };
};

export type DeliveryLogEntry = {
  readonly id: string;
  readonly provider: ProviderId;
  readonly operation: CallbackOperation;
  readonly externalRoundId: string;
  readonly idempotencyKey: string;
  readonly attempts: number;
  readonly outcome: DeliveryOutcome;
  readonly lastStatus: number | null;
  readonly lastError: string | null;
  readonly endedAt: string | null;
};

export const toDeliveryLogEntry = (record: CallbackRecord): DeliveryLogEntry => ({
  id: record.id,
  provider: record.providerId,
  operation: record.operation,
  externalRoundId: record.externalRoundId,
  idempotencyKey: record.idempotencyKey,
  attempts: record.attempts,
  outcome: record.outcome,
  lastStatus: record.lastStatus,
  lastError: record.lastError,
  endedAt: record.endedAt,
});
