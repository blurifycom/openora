import {
  createEventStreamGenerator,
  getUserId,
  mapErrors,
  requireAdmin,
  type AdminGuard,
} from '@openora/core/server';
import { getKycForPlayer } from '../service/kyc/get-kyc-standing.js';
import { kycStatusChannel } from '../service/kyc/kyc-status-channel.js';
import { toPlayerSummaryView } from '../service/kyc/to-player-summary-view.js';
import type { KycStatusUpdate } from '../contract/index.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';
import { submitKycVerification } from '../service/kyc-submission/submit-kyc-verification.js';
import { KycVerificationInProgressError } from '../service/shared/shared.errors.js';
import { createHash } from 'node:crypto';
import { ORPCError } from '@orpc/server';

export function kycRouter(
  os: ComplianceOs,
  {
    kyc,
    realtime,
    kycAdapter,
    webhookVerifier,
    jobQueue,
    kycDecisionSyncQueue,
  }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    getPlayerKyc: os.getPlayerKyc
      .use(requireAdmin(adminGuard, 'compliance', 'view'))
      .handler(({ input }) => getKycForPlayer(kyc, input.userId)),

    getMyKyc: os.getMyKyc.handler(({ context }) =>
      getKycForPlayer(kyc, getUserId(context)).then(toPlayerSummaryView),
    ),

    streamKycStatus: os.streamKycStatus.handler(({ signal, context }) => {
      const channel = kycStatusChannel(getUserId(context));
      return createEventStreamGenerator<KycStatusUpdate>(
        (push) => realtime.subscribe<KycStatusUpdate>(channel, push),
        { signal },
      );
    }),

    submitKyc: os.submitKyc.handler(({ input, context }) =>
      mapErrors({ CONFLICT: KycVerificationInProgressError }, () =>
        submitKycVerification(kyc, getUserId(context), input, context.clientMeta),
      ),
    ),

    kycWebhook: os.kycWebhook.handler(async ({ context }) => {
      const { rawBody, request } = context;
      if (rawBody === undefined || !(await webhookVerifier.verify(rawBody, request.headers))) {
        throw new ORPCError('UNAUTHORIZED', { message: 'Invalid KYC webhook signature' });
      }
      const decision = kycAdapter.parseWebhook?.(rawBody, request.headers);
      if (decision) {
        const { referenceId, status, tier } = decision;
        await jobQueue.enqueue(
          kycDecisionSyncQueue,
          { referenceId, status, tier, receivedAt: new Date().toISOString() },
          {
            idempotencyKey: `kyc-decision-sync:${createHash('sha256').update(rawBody).digest('hex')}`,
            orderingKey: referenceId,
            attempts: 10,
            backoff: { type: 'exponential', delayMs: 1_000 },
          },
        );
      }
      return { ok: true as const };
    }),
  };
}
