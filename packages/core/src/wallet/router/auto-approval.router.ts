import { type AdminGuard } from '@openora/core/server';
import { mapErrors } from '@openora/core/server';
import { AutoWithdrawalConfigNotFoundError } from '../service/auto-approval/auto-approval.errors.js';
import { getAutoWithdrawalRule } from '../service/auto-approval/get-auto-withdrawal-rule.js';
import { setAutoWithdrawalRule } from '../service/auto-approval/set-auto-withdrawal-rule.js';
import { deleteAutoWithdrawalRule } from '../service/auto-approval/delete-auto-withdrawal-rule.js';
import { setAutoWithdrawalConfig } from '../service/auto-approval/set-auto-withdrawal-config.js';
import { getAutoWithdrawalConfig } from '../service/auto-approval/get-auto-withdrawal-config.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

function autoWithdrawalRuleHandlers(
  os: WalletOs,
  { wallet, audit }: Pick<WalletGroupDeps, 'wallet' | 'audit'>,
  adminGuard: AdminGuard,
) {
  return {
    set: os.autoWithdrawalRules.set.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assert(context, 'withdrawal', 'auto-rule');
      const before = await getAutoWithdrawalRule(wallet, input.userId);
      const rule = await setAutoWithdrawalRule(wallet, {
        userId: input.userId,
        threshold: input.threshold,
        reason: input.reason,
        createdBy: adminId,
      });
      await audit.record({
        actorId: adminId,
        actorType: 'admin',
        action: 'wallet.auto_withdrawal_rule.set',
        resourceType: 'auto_withdrawal_rule',
        resourceId: input.userId,
        before: before ? { threshold: before.threshold, reason: before.reason } : null,
        after: { threshold: rule.threshold, reason: rule.reason },
        ip,
        userAgent,
      });
      return rule;
    }),

    get: os.autoWithdrawalRules.get.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'withdrawal', 'auto-rule');
      return getAutoWithdrawalRule(wallet, input.userId);
    }),

    delete: os.autoWithdrawalRules.delete.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assert(context, 'withdrawal', 'auto-rule');
      const before = await getAutoWithdrawalRule(wallet, input.userId);
      const deleted = await deleteAutoWithdrawalRule(wallet, input.userId);
      if (deleted) {
        await audit.record({
          actorId: adminId,
          actorType: 'admin',
          action: 'wallet.auto_withdrawal_rule.deleted',
          resourceType: 'auto_withdrawal_rule',
          resourceId: input.userId,
          before: before ? { threshold: before.threshold, reason: before.reason } : null,
          after: null,
          ip,
          userAgent,
        });
      }
      return deleted;
    }),
  };
}

export function autoApprovalRouter(
  os: WalletOs,
  { wallet, audit }: WalletGroupDeps,
  adminGuard: AdminGuard,
) {
  return {
    autoWithdrawalRules: autoWithdrawalRuleHandlers(os, { wallet, audit }, adminGuard),

    autoWithdrawalConfig: {
      set: os.autoWithdrawalConfig.set.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'auto-withdrawal-config', 'update');
        return setAutoWithdrawalConfig(wallet, adminId, input, { ip, userAgent });
      }),

      get: os.autoWithdrawalConfig.get.handler(async ({ context }) => {
        await adminGuard.assert(context, 'auto-withdrawal-config', 'view');
        return mapErrors({ NOT_FOUND: AutoWithdrawalConfigNotFoundError }, () =>
          getAutoWithdrawalConfig(wallet),
        );
      }),
    },
  };
}
