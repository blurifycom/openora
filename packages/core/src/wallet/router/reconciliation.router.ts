import { type AdminGuard, mapErrors, requireAdmin } from '@openora/core/server';
import { randomUUID } from 'node:crypto';
import { PlayerNotFoundError } from '../service/shared/shared.errors.js';
import {
  HeldDepositNotFoundError,
  DepositStillHeldError,
  DepositAlreadyOnLedgerError,
} from '../service/deposit/deposit.errors.js';
import {
  ReconciliationFindingNotFoundError,
  ReconciliationCreditTransactionNotFoundError,
  ReconciliationCreditMismatchError,
  ReconciliationOutcomeNotAllowedError,
  ReconciliationRefundAmountError,
  ReconciliationAttributionError,
  DepositAlreadyRefundedError,
} from '../service/reconciliation/reconciliation.errors.js';
import { LEDGER_INVARIANT_QUEUE } from '../service/ledger-invariant/run-ledger-invariant-check.js';
import { listFindings } from '../service/reconciliation/list-findings.js';
import { isLedgerFinding } from '../service/reconciliation/assert-outcome-allowed.js';
import { resolveFinding } from '../service/reconciliation/resolve-finding.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

function resolveFindingHandler(
  os: WalletOs,
  reconciliation: WalletGroupDeps['reconciliation'],
  adminGuard: AdminGuard,
) {
  return os.reconciliation.resolve
    .use(requireAdmin(adminGuard, 'wallet-reconciliation', 'resolve'))
    .handler(async ({ input, context }) => {
      const { userId: adminId, ip, userAgent } = context.admin;
      const { outcome } = input.resolution;
      if (
        outcome === 'credited' ||
        outcome === 'released' ||
        outcome === 'rebaselined' ||
        (outcome === 'dismissed' && (await isLedgerFinding(reconciliation, input.id)))
      ) {
        await adminGuard.assertSuperAdmin(context);
      }
      return mapErrors(
        {
          NOT_FOUND: [
            ReconciliationFindingNotFoundError,
            ReconciliationCreditTransactionNotFoundError,
            PlayerNotFoundError,
          ],
          CONFLICT: [
            ReconciliationCreditMismatchError,
            ReconciliationOutcomeNotAllowedError,
            ReconciliationRefundAmountError,
            ReconciliationAttributionError,
            HeldDepositNotFoundError,
            DepositStillHeldError,
            DepositAlreadyOnLedgerError,
            DepositAlreadyRefundedError,
          ],
        },
        () => resolveFinding(reconciliation, { ...input, adminId, meta: { ip, userAgent } }),
      );
    });
}

function ledgerInvariantHandler(
  os: WalletOs,
  { audit, jobQueue }: Pick<WalletGroupDeps, 'audit' | 'jobQueue'>,
  adminGuard: AdminGuard,
) {
  return os.reconciliation.ledgerInvariant
    .use(requireAdmin(adminGuard, 'wallet-reconciliation', 'run'))
    .handler(async ({ input, context }) => {
      const { userId: adminId } = context.admin;
      const runId = randomUUID();
      if (input.backfillBaselines) {
        const { ip, userAgent } = await adminGuard.assertSuperAdmin(context, {
          resource: 'wallet-reconciliation',
          action: 'ledgerInvariant',
        });
        await audit.record({
          actorId: adminId,
          actorType: 'admin',
          action: 'wallet.ledger_invariant_run.requested',
          resourceType: 'wallet_job_run',
          resourceId: runId,
          after: { runId, backfillBaselines: true },
          ip,
          userAgent,
        });
      }
      await jobQueue.enqueue(LEDGER_INVARIANT_QUEUE, {
        runId,
        backfillBaselines: input.backfillBaselines,
      });
      return { runId };
    });
}

export function reconciliationRouter(
  os: WalletOs,
  { reconciliation, jobQueue, reconciliationQueue, audit }: WalletGroupDeps,
  adminGuard: AdminGuard,
) {
  return {
    reconciliation: {
      list: os.reconciliation.list
        .use(requireAdmin(adminGuard, 'wallet-reconciliation', 'view'))
        .handler(async ({ input }) => {
          return listFindings(reconciliation, input);
        }),

      resolve: resolveFindingHandler(os, reconciliation, adminGuard),

      run: os.reconciliation.run
        .use(requireAdmin(adminGuard, 'wallet-reconciliation', 'run'))
        .handler(async () => {
          const runId = randomUUID();
          await jobQueue.enqueue(reconciliationQueue, { runId });
          return { runId };
        }),

      ledgerInvariant: ledgerInvariantHandler(os, { audit, jobQueue }, adminGuard),
    },
  };
}
