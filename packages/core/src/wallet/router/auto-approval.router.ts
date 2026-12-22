import { type AdminGuard, requireAdmin, mapErrors } from '@openora/core/server';
import { AutoWithdrawalConfigNotFoundError } from '../service/auto-approval/auto-approval.errors.js';
import { getAutoWithdrawalRule } from '../service/auto-approval/get-auto-withdrawal-rule.js';
import { setAutoWithdrawalRule } from '../service/auto-approval/set-auto-withdrawal-rule.js';
import { deleteAutoWithdrawalRule } from '../service/auto-approval/delete-auto-withdrawal-rule.js';
import { setAutoWithdrawalConfig } from '../service/auto-approval/set-auto-withdrawal-config.js';
import { getAutoWithdrawalConfig } from '../service/auto-approval/get-auto-withdrawal-config.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

function autoWithdrawalRuleHandlers(
  os: WalletOs,
  { wallet }: Pick<WalletGroupDeps, 'wallet'>,
  adminGuard: AdminGuard,
) {
  return {
    set: os.autoWithdrawalRules.set
      .use(requireAdmin(adminGuard, 'withdrawal', 'auto-rule'))
      .handler(async ({ input, context }) => {
        const { userId: adminId, ip, userAgent } = context.admin;
        return setAutoWithdrawalRule(wallet, { ...input, createdBy: adminId }, { ip, userAgent });
      }),

    get: os.autoWithdrawalRules.get
      .use(requireAdmin(adminGuard, 'withdrawal', 'auto-rule'))
      .handler(async ({ input }) => {
        return getAutoWithdrawalRule(wallet, input.userId);
      }),

    delete: os.autoWithdrawalRules.delete
      .use(requireAdmin(adminGuard, 'withdrawal', 'auto-rule'))
      .handler(async ({ input, context }) => {
        const { userId: adminId, ip, userAgent } = context.admin;
        return deleteAutoWithdrawalRule(wallet, adminId, input.userId, { ip, userAgent });
      }),
  };
}

export function autoApprovalRouter(
  os: WalletOs,
  { wallet }: WalletGroupDeps,
  adminGuard: AdminGuard,
) {
  return {
    autoWithdrawalRules: autoWithdrawalRuleHandlers(os, { wallet }, adminGuard),

    autoWithdrawalConfig: {
      set: os.autoWithdrawalConfig.set
        .use(requireAdmin(adminGuard, 'auto-withdrawal-config', 'update'))
        .handler(async ({ input, context }) => {
          const { userId: adminId, ip, userAgent } = context.admin;
          return setAutoWithdrawalConfig(wallet, adminId, input, { ip, userAgent });
        }),

      get: os.autoWithdrawalConfig.get
        .use(requireAdmin(adminGuard, 'auto-withdrawal-config', 'view'))
        .handler(async () => {
          return mapErrors({ NOT_FOUND: AutoWithdrawalConfigNotFoundError }, () =>
            getAutoWithdrawalConfig(wallet),
          );
        }),
    },
  };
}
