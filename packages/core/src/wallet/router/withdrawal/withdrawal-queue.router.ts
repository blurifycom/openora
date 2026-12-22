import { type AdminGuard } from '@openora/core/server';
import { mapErrors } from '@openora/core/server';
import { PaymentRejectedError } from '@openora/core/contracts';
import {
  WithdrawalNotFoundError,
  WithdrawalNotPendingError,
  KycRequiredError,
  WithdrawalLockedError,
  WithdrawalHeldError,
  WithdrawalPinLockedError,
} from '../../service/withdrawal/withdrawal.errors.js';
import { listWithdrawals } from '../../service/withdrawal-queue/list-withdrawals.js';
import { summarizeWithdrawals } from '../../service/withdrawal-queue/summarize-withdrawals.js';
import { approveWithdrawal } from '../../service/withdrawal-approval/approve-withdrawal.js';
import { rejectWithdrawal } from '../../service/withdrawal-approval/reject-withdrawal.js';
import { type WalletOs, type WalletGroupDeps } from '../shared.js';

export function withdrawalQueueRouter(
  os: WalletOs,
  { wallet }: WalletGroupDeps,
  adminGuard: AdminGuard,
) {
  return {
    withdrawals: {
      list: os.withdrawals.list.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'withdrawal', 'view');
        return listWithdrawals(wallet, input);
      }),

      summary: os.withdrawals.summary.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'withdrawal', 'view');
        return summarizeWithdrawals(wallet, input);
      }),

      approve: os.withdrawals.approve.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'withdrawal', 'approve');
        return mapErrors(
          {
            NOT_FOUND: WithdrawalNotFoundError,
            CONFLICT: [
              WithdrawalNotPendingError,
              WithdrawalLockedError,
              WithdrawalHeldError,
              WithdrawalPinLockedError,
              KycRequiredError,
              PaymentRejectedError,
            ],
          },
          () => approveWithdrawal(wallet, adminId, input.withdrawalId, { ip, userAgent }),
        );
      }),

      reject: os.withdrawals.reject.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'withdrawal', 'reject');
        return mapErrors(
          { NOT_FOUND: WithdrawalNotFoundError, CONFLICT: WithdrawalNotPendingError },
          () =>
            rejectWithdrawal(wallet, adminId, input.withdrawalId, input.reason, { ip, userAgent }),
        );
      }),
    },
  };
}
