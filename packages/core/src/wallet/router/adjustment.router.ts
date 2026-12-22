import { type AdminGuard } from '@openora/core/server';
import { mapErrors } from '@openora/core/server';
import {
  InsufficientBalanceError,
  IdempotencyKeyReuseError,
  PlayerNotFoundError,
  WalletReferenceRateUnavailableError,
} from '../service/shared/shared.errors.js';
import {
  ManualAdjustmentNotFoundError,
  ManualAdjustmentNotPendingError,
  ManualAdjustmentRequesterMissingError,
  ManualAdjustmentSelfApprovalError,
} from '../service/adjustment/adjustment.errors.js';
import { manualAdjust } from '../service/adjustment/manual-adjust.js';
import { listPendingManualAdjustments } from '../service/adjustment/list-pending-manual-adjustments.js';
import { approveManualAdjustment } from '../service/adjustment/approve-manual-adjustment.js';
import { rejectManualAdjustment } from '../service/adjustment/reject-manual-adjustment.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

function manualAdjustmentDecisionHandlers(
  os: WalletOs,
  wallet: WalletGroupDeps['wallet'],
  adminGuard: AdminGuard,
) {
  return {
    approve: os.manualAdjustments.approve.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assertSuperAdmin(context, {
        resource: 'wallet',
        action: 'approveManualAdjustment',
      });
      return mapErrors(
        {
          NOT_FOUND: [ManualAdjustmentNotFoundError, PlayerNotFoundError],
          BAD_REQUEST: InsufficientBalanceError,
          CONFLICT: [
            ManualAdjustmentNotPendingError,
            ManualAdjustmentSelfApprovalError,
            ManualAdjustmentRequesterMissingError,
          ],
        },
        () =>
          approveManualAdjustment(wallet, {
            adminId,
            transactionId: input.transactionId,
            ip,
            userAgent,
          }),
      );
    }),

    reject: os.manualAdjustments.reject.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assertSuperAdmin(context, {
        resource: 'wallet',
        action: 'rejectManualAdjustment',
      });
      return mapErrors(
        {
          NOT_FOUND: ManualAdjustmentNotFoundError,
          CONFLICT: [ManualAdjustmentNotPendingError, ManualAdjustmentRequesterMissingError],
        },
        () =>
          rejectManualAdjustment(wallet, {
            adminId,
            transactionId: input.transactionId,
            reason: input.reason,
            ip,
            userAgent,
          }),
      );
    }),
  };
}

export function adjustmentRouter(
  os: WalletOs,
  { wallet }: WalletGroupDeps,
  adminGuard: AdminGuard,
) {
  return {
    manualAdjustment: os.manualAdjustment.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assertSuperAdmin(context, {
        resource: 'wallet',
        action: 'manualAdjustment',
      });
      return mapErrors(
        {
          NOT_FOUND: PlayerNotFoundError,
          BAD_REQUEST: InsufficientBalanceError,
          CONFLICT: IdempotencyKeyReuseError,
          SERVICE_UNAVAILABLE: WalletReferenceRateUnavailableError,
        },
        () => manualAdjust(wallet, { ...input, adminId, ip, userAgent }),
      );
    }),

    manualAdjustments: {
      listPending: os.manualAdjustments.listPending.handler(async ({ input, context }) => {
        await adminGuard.assertSuperAdmin(context, {
          resource: 'wallet',
          action: 'listManualAdjustments',
        });
        return listPendingManualAdjustments(wallet, input);
      }),

      ...manualAdjustmentDecisionHandlers(os, wallet, adminGuard),
    },
  };
}
