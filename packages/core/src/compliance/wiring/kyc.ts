import * as z from 'zod';
import {
  AUDIT_WRITER,
  CACHE,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  KYC_ADAPTER,
  KYC_STATUS_WRITER,
  KYC_VENDOR_STATUSES,
  KycTierSchema,
  UuidSchema,
  WALLET_READER,
  queue,
  type KycAdapter,
} from '@openora/core/contracts';
import { DRIZZLE, EVENT_BUS, onValidEvent, optionalPort } from '@openora/core/server';
import { createHmacKycWebhookVerifier } from '../adapters/create-hmac-kyc-webhook-verifier.js';
import { createKycWithdrawalGate } from '../adapters/create-kyc-withdrawal-gate.js';
import { resolveKycRequirement } from '../service/kyc-config/resolve-kyc-requirement.js';
import { recordUnappliedKycDecision } from '../service/kyc-decision/record-unapplied-kyc-decision.js';
import { syncKycDecision } from '../service/kyc-decision/sync-kyc-decision.js';
import { applyKycExemption } from '../service/kyc-staff/apply-kyc-exemption.js';
import { reverifyOnDeposit } from '../service/kyc-staff/reverify-on-deposit.js';
import { createKycDeps } from '../service/kyc/deps.js';
import { KycReferenceUnknownError } from '../service/kyc/kyc.errors.js';
import { kycStatusChannel } from '../service/kyc/kyc-status-channel.js';
import {
  complianceLogger,
  platformConfigOf,
  startedRuntime,
  type ComplianceContainer,
  type CompliancePluginContext,
  type ComplianceRuntimeReader,
} from './shared.js';

export const KYC_DECISION_SYNC_QUEUE = queue('kyc-decision-sync');
const KYC_EXEMPTION_QUEUE = queue('kyc-exemption');

const KycDecisionSyncJobSchema = z.object({
  referenceId: z.string().min(1),
  status: z.enum(KYC_VENDOR_STATUSES),
  tier: KycTierSchema.optional(),
  receivedAt: z.iso.datetime(),
});

const KycExemptionJobSchema = z.object({
  userId: UuidSchema,
  countryCode: z.string().length(2).nullable(),
});

const WebhookSecretSchema = z.string().min(1).optional();

export const kycDepsOf = (c: ComplianceContainer) =>
  createKycDeps({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    audit: c.get(AUDIT_WRITER),
    kycAdapter: c.get(KYC_ADAPTER),
    statusWriter: c.get(KYC_STATUS_WRITER),
    identityReader: c.get(IDENTITY_READER),
    platformConfig: platformConfigOf(c),
    exchangeRateReader: optionalPort(c, EXCHANGE_RATE_READER),
    walletReader: c.get(WALLET_READER),
  });

export const kycWithdrawalGateOf = (c: ComplianceContainer) =>
  createKycWithdrawalGate({
    drizzle: c.get(DRIZZLE),
    rates: c.get(EXCHANGE_RATE_READER),
    walletReader: c.get(WALLET_READER),
  });

export function kycWebhookVerifierOf(c: ComplianceContainer) {
  const envName = platformConfigOf(c)?.kyc?.webhookSecretEnv ?? 'KYC_WEBHOOK_SECRET';
  return createHmacKycWebhookVerifier(
    WebhookSecretSchema.parse(process.env[envName] || undefined),
    c.get(CACHE),
  );
}

export function assertWithdrawalGateIsReal(c: ComplianceContainer, kycAdapter: KycAdapter): void {
  if (!platformConfigOf(c)?.kyc?.gateWithdrawals || !kycAdapter.autoApproves) {
    return;
  }
  const message =
    'kyc.gateWithdrawals is enabled but the bound KYC_ADAPTER auto-approves (MockKycAdapter). Bind a real provider or the withdrawal gate is a no-op.';
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(message);
  }
  complianceLogger.warn(message);
}

export function wireKycEvents(
  { events }: CompliancePluginContext,
  runtime: ComplianceRuntimeReader,
): void {
  onValidEvent(events, 'compliance.kyc.updated', async ({ userId, status, tier }, envelope) => {
    const realtime = runtime()?.realtime;
    if (realtime && envelope && tier === 'basic') {
      await realtime.publish(kycStatusChannel(userId), {
        eventId: envelope.eventId,
        status,
        tier,
      });
    }
  });

  onValidEvent(events, 'wallet.deposit.completed', async ({ userId }) => {
    await reverifyOnDeposit(startedRuntime(runtime).kyc, userId);
  });

  onValidEvent(events, 'identity.user.registered', async ({ userId, countryCode }) => {
    await startedRuntime(runtime).jobQueue.enqueue(
      KYC_EXEMPTION_QUEUE,
      { userId, countryCode: countryCode ?? null },
      {
        idempotencyKey: `kyc-exemption:${userId}`,
        orderingKey: userId,
        attempts: 10,
        backoff: { type: 'exponential', delayMs: 1_000 },
      },
    );
  });
}

export function wireKycJobs(
  { jobs }: CompliancePluginContext,
  runtime: ComplianceRuntimeReader,
): void {
  jobs.worker({
    queue: KYC_DECISION_SYNC_QUEUE,
    schema: KycDecisionSyncJobSchema,
    handler: async ({ payload: { referenceId, status, tier, receivedAt } }) => {
      const applied = await syncKycDecision(startedRuntime(runtime).kyc, {
        referenceId,
        status,
        receivedAt: new Date(receivedAt),
        webhookTier: tier,
      });
      if (!applied) {
        throw new KycReferenceUnknownError(referenceId);
      }
    },
    onDeadLetter: ({ payload: { referenceId, status, tier, receivedAt } }, error) =>
      recordUnappliedKycDecision(
        startedRuntime(runtime).kyc,
        { referenceId, status, tier: tier ?? null, receivedAt: new Date(receivedAt) },
        error,
      ),
  });

  jobs.worker({
    queue: KYC_EXEMPTION_QUEUE,
    schema: KycExemptionJobSchema,
    options: { serializeByOrderingKey: true },
    handler: async ({ payload: { userId, countryCode } }) => {
      const { geo, kyc } = startedRuntime(runtime);
      const { required, reason } = await resolveKycRequirement(geo, countryCode);
      if (!required && (reason === 'global_disabled' || reason === 'country_exempt')) {
        await applyKycExemption(kyc, userId, { countryCode, reason });
      }
    },
  });
}
