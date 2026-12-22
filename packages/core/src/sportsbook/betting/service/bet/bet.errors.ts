import { makeNotFoundError, makeConflictError } from '@openora/core/server';
import type { SportsbookRefusalReason } from '@openora/core/contracts';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookFindingArgs } from '../shared/file-finding.js';
import type { TxKey, BetKey } from './bet.types.js';
import { walletRef } from './wallet-ref.js';
import type { SportsbookBetRow } from '../../schema/index.js';

export class LedgerRefusal extends Error {
  constructor(
    readonly reason: SportsbookRefusalReason,
    readonly finding?: SportsbookFindingArgs,
  ) {
    super(`sportsbook ledger refused: ${reason}`);
    this.name = 'LedgerRefusal';
  }
}

export class LedgerRaceLost extends Error {
  readonly refusal: LedgerRefusal;

  constructor(
    what: string,
    key: TxKey & BetKey,
    owner: Pick<SportsbookFindingArgs, 'betId' | 'userId'>,
    walletTransactionId: string | undefined,
  ) {
    super(`sportsbook ledger: the wallet holds ${what} the ledger never recorded`);
    this.name = 'LedgerRaceLost';
    const { provider, providerTxId } = key;
    const { providerName, providerRefId } = walletRef(key);
    this.refusal = new LedgerRefusal('fingerprint_mismatch', {
      kind: 'fingerprint_mismatch',
      dedupeKey: `wallet_ref:${provider}:${providerTxId}`,
      provider,
      ...owner,
      detail: {
        providerTxId,
        walletRefTaken: what,
        walletRef: `${providerName}/${providerRefId}`,
        walletTransactionId,
      },
    });
  }
}

export const SportsbookAlignProviderError = makeConflictError(
  { name: 'SportsbookAlignProviderError', code: 'CONFLICT' },
  'This bet belongs to a provider that is not bound',
  { reason: 'provider_not_bound' },
);

export const SportsbookBetChangedError = makeConflictError(
  { name: 'SportsbookBetChangedError', code: 'CONFLICT' },
  'The bet changed while the provider was asked; align it again',
  { reason: 'bet_changed' },
);

export class SportsbookAlignRefusedError extends Error {
  readonly data: { reason: 'ledger_refused'; refusal: SportsbookRefusalReason; applied: string };

  constructor(refusal: SportsbookRefusalReason, applied: readonly SportsbookTransactionKind[]) {
    super(`The ledger refused to align this bet: ${refusal}`);
    this.name = 'SportsbookAlignRefusedError';
    this.data = { reason: 'ledger_refused', refusal, applied: applied.join(',') };
  }
}

export const SportsbookBetNotFoundError = makeNotFoundError('SportsbookBet', 'NOT_FOUND');

export function ledgerMismatch(
  { provider, providerTxId }: TxKey,
  owner: Pick<SportsbookFindingArgs, 'betId' | 'userId'>,
  detail: Record<string, string>,
): LedgerRefusal {
  return new LedgerRefusal('illegal_transition', {
    kind: 'provider_mismatch',
    dedupeKey: `provider_mismatch:${provider}:${providerTxId}`,
    provider,
    ...owner,
    detail: { providerTxId, ...detail },
  });
}

export function transitionRefused(
  { provider, providerTxId }: TxKey,
  kind: SportsbookTransactionKind,
  bet: SportsbookBetRow | undefined,
): LedgerRefusal {
  return new LedgerRefusal('illegal_transition', {
    kind: 'provider_mismatch',
    dedupeKey: `provider_mismatch:${provider}:${providerTxId}`,
    provider,
    betId: bet?.id ?? null,
    userId: bet?.userId ?? null,
    detail: {
      providerTxId,
      requested: kind,
      betStatus: bet?.status ?? null,
      betVersion: bet?.version ?? null,
    },
  });
}

export function invalidAmount(
  { provider, providerTxId }: TxKey,
  detail: Record<string, unknown>,
  owner: Pick<SportsbookFindingArgs, 'betId' | 'userId'> = {},
): LedgerRefusal {
  return new LedgerRefusal('invalid_amount', {
    kind: 'invalid_amount',
    dedupeKey: `invalid_amount:${provider}:${providerTxId}`,
    provider,
    ...owner,
    detail: { providerTxId, ...detail },
  });
}
