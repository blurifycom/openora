import { and, not, gt, asc, count } from 'drizzle-orm';
import {
  WalletReplayMismatchError,
  WalletCommandAmountError,
  type Uuid,
  type ClientMeta,
} from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import type {
  TransferGrantConversionFailure,
  ConvertTransferGrantsInput,
  ConvertTransferGrantsResult,
  ConvertedTransferGrant,
} from '../../contract/index.js';
import { promoGrant } from '../../schema/index.js';
import type { GrantConversionDeps } from '../shared/deps.js';
import {
  TransferGrantCreditRefusedError,
  TransferGrantConversionUnavailableError,
  TransferGrantConversionWalletUnavailableError,
} from './conversion.errors.js';
import type { WalletPorts } from './conversion.types.js';
import { convertGrant } from './convert-grant.js';
import { isLiveTransferGrant, openRound, previewConversion } from './preview-conversion.js';

const failureOf = (err: unknown): TransferGrantConversionFailure =>
  err instanceof TransferGrantCreditRefusedError
    ? 'credit_refused'
    : err instanceof WalletReplayMismatchError
      ? 'replay_mismatch'
      : err instanceof WalletCommandAmountError
        ? 'invalid_amount'
        : 'failed';

type Attempt =
  | { outcome: ConvertedTransferGrant | 'open_round' | null }
  | { failure: NonNullable<ConvertTransferGrantsResult['failed']>[number] };

export async function convertTransferGrants(
  deps: GrantConversionDeps,
  { sources, limit, dryRun, after }: ConvertTransferGrantsInput,
  actor: { id: Uuid; meta?: ClientMeta | undefined },
): Promise<ConvertTransferGrantsResult> {
  const wallet = resolveWalletPorts(deps);
  const candidates = await deps.drizzle.db
    .select({ id: promoGrant.id })
    .from(promoGrant)
    .where(
      and(
        isLiveTransferGrant(sources),
        not(openRound),
        after === undefined ? undefined : gt(promoGrant.id, after),
      ),
    )
    .orderBy(asc(promoGrant.id))
    .limit(limit);

  const attempts = await mapConcurrent(candidates, 1, async ({ id }): Promise<Attempt> => {
    return dryRun
      ? { outcome: await previewConversion(deps, id, sources) }
      : await convertGrant(deps, wallet, { grantId: id, sources }, actor).then(
          (outcome) => ({ outcome }),
          (err: unknown) => {
            deps.logger.error(
              { grantId: id, err },
              'transfer grant conversion failed; the grant stays live',
            );
            return { failure: { grantId: id, reason: failureOf(err) } };
          },
        );
  });
  const converted = attempts.flatMap((attempt) =>
    'outcome' in attempt && attempt.outcome !== null && attempt.outcome !== 'open_round'
      ? [attempt.outcome]
      : [],
  );
  const failed = attempts.flatMap((attempt) => ('failure' in attempt ? [attempt.failure] : []));

  const [left] = await deps.drizzle.db
    .select({ n: count() })
    .from(promoGrant)
    .where(isLiveTransferGrant(sources));
  const [open] = await deps.drizzle.db
    .select({ n: count() })
    .from(promoGrant)
    .where(and(isLiveTransferGrant(sources), openRound));
  return {
    converted,
    ...(failed.length > 0 ? { failed } : {}),
    skippedOpenRound: open?.n ?? 0,
    remaining: left?.n ?? 0,
    nextCursor: candidates.length < limit ? null : (candidates.at(-1)?.id ?? null),
  };
}

function resolveWalletPorts(deps: GrantConversionDeps): WalletPorts {
  if (!deps.turnoverOn) {
    throw new TransferGrantConversionUnavailableError();
  }
  const wallet = deps.wallet();
  if (!wallet?.addTurnoverRequirement || !wallet.movableFunds) {
    throw new TransferGrantConversionWalletUnavailableError();
  }
  return {
    credit: wallet.credit.bind(wallet),
    movableFunds: wallet.movableFunds.bind(wallet),
    addTurnoverRequirement: wallet.addTurnoverRequirement.bind(wallet),
  };
}
