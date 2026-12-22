import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { bulkApproveKyc } from '../service/kyc-staff/bulk-approve-kyc.js';
import { overrideKycStatus } from '../service/kyc-staff/override-kyc-status.js';
import { requestKycResubmission } from '../service/kyc-staff/request-kyc-resubmission.js';
import {
  KycVerificationInProgressError,
  PlayerNotFoundError,
} from '../service/shared/shared.errors.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

export function kycStaffRouter(
  os: ComplianceOs,
  { kyc, audit, requireApprovalForDirectKycOverride }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    requestKycResubmission: os.requestKycResubmission
      .use(requireAdmin(adminGuard, 'compliance', 'override-limit'))
      .handler(({ input, context }) =>
        mapErrors(
          { NOT_FOUND: PlayerNotFoundError, CONFLICT: KycVerificationInProgressError },
          () =>
            requestKycResubmission(kyc, {
              userId: input.userId,
              tier: input.tier,
              reason: input.reason,
              actorId: context.admin.userId,
            }),
        ),
      ),

    overrideKycStatus: os.overrideKycStatus
      .use(requireAdmin(adminGuard, 'compliance', 'override-limit'))
      .handler(async ({ input, context }) => {
        if (requireApprovalForDirectKycOverride) {
          await adminGuard.assert(context, 'kyc-override-approval', 'approve');
        }
        return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () =>
          overrideKycStatus(kyc, {
            userId: input.userId,
            tier: input.tier,
            status: input.status,
            reason: input.reason,
            actorId: context.admin.userId,
          }),
        );
      }),

    bulkApproveKyc: os.bulkApproveKyc
      .use(requireAdmin(adminGuard, 'compliance', 'override-limit'))
      .handler(async ({ input, context }) => {
        const { userIds, tier, reason } = input;
        const { userId } = context.admin;
        if (requireApprovalForDirectKycOverride) {
          await adminGuard.assert(context, 'kyc-override-approval', 'approve');
        }
        const results = await bulkApproveKyc(kyc, { userIds, tier, reason, actorId: userId });
        await audit.record({
          actorId: userId,
          actorType: 'admin',
          action: 'compliance.kyc.bulk_approve',
          resourceType: 'compliance',
          resourceId: null,
          after: { tier, reason, results },
        });
        return { results };
      }),
  };
}
