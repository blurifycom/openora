import * as z from 'zod';
import {
  KycCheckResultSchema,
  KycStatusSchema,
  KycTierSchema,
  TimestampSchema,
  UuidSchema,
} from '@openora/core/contracts';
import { KycDocumentTypeSchema, KycTriggeredBySchema } from './shared.js';
import { eventIterator, oc } from '@orpc/contract';

export const KycRiskSignalsSchema = z.object({
  vpnOrTorDetected: z.boolean(),
  dataCenterIpDetected: z.boolean(),
  duplicateDeviceDetected: z.boolean(),
  highRiskCountryDetected: z.boolean(),
  deviceFingerprints: z.array(z.string()),
});

export const KycVerificationSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  provider: z.string(),
  referenceId: z.string(),
  tier: KycTierSchema,
  status: KycStatusSchema,
  documentTypes: z.array(KycDocumentTypeSchema),
  decisionReason: z.string().nullable(),
  triggeredBy: KycTriggeredBySchema,
  riskSignals: KycRiskSignalsSchema.nullable(),
  checks: z.array(KycCheckResultSchema).nullable(),
  submittedAt: TimestampSchema,
  decidedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export const PlayerKycViewSchema = z.object({
  basic: z.object({
    current: KycVerificationSchema.nullable(),
    history: z.array(KycVerificationSchema),
  }),
  advanced: z.object({
    current: KycVerificationSchema.nullable(),
    history: z.array(KycVerificationSchema),
  }),
});

export type PlayerKycView = z.infer<typeof PlayerKycViewSchema>;

export type KycVerification = z.infer<typeof KycVerificationSchema>;

export const KycVerificationSummarySchema = z.object({
  tier: KycTierSchema,
  status: KycStatusSchema,
  documentTypes: z.array(KycDocumentTypeSchema),
  exempt: z.boolean(),
  submittedAt: TimestampSchema,
  decidedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type KycVerificationSummary = z.infer<typeof KycVerificationSummarySchema>;

export const PlayerKycSummaryViewSchema = z.object({
  basic: z.object({
    current: KycVerificationSummarySchema.nullable(),
    history: z.array(KycVerificationSummarySchema),
  }),
  advanced: z.object({
    current: KycVerificationSummarySchema.nullable(),
    history: z.array(KycVerificationSummarySchema),
  }),
});

export type PlayerKycSummaryView = z.infer<typeof PlayerKycSummaryViewSchema>;

export const KycStatusUpdateSchema = z.object({
  eventId: UuidSchema,
  status: KycStatusSchema,
  tier: KycTierSchema,
});

export type KycStatusUpdate = z.infer<typeof KycStatusUpdateSchema>;

export const KycDocumentSchema = z.object({
  type: KycDocumentTypeSchema,
  frontUrl: z.string().min(1),
  backUrl: z.string().min(1).optional(),
});

export const SubmitKycInputSchema = z.object({
  tier: KycTierSchema,
  documents: z.array(KycDocumentSchema),
});

export type SubmitKycInput = z.infer<typeof SubmitKycInputSchema>;

export const SubmitKycOutputSchema = KycVerificationSchema.extend({
  verificationUrl: z.string().optional(),
});

export type SubmitKycOutput = z.infer<typeof SubmitKycOutputSchema>;

export const kycContract = {
  getPlayerKyc: oc
    .route({ method: 'GET', path: '/compliance/players/{userId}/kyc' })
    .input(z.object({ userId: UuidSchema }))
    .output(PlayerKycViewSchema),

  getMyKyc: oc
    .route({ method: 'GET', path: '/compliance/kyc/me' })
    .output(PlayerKycSummaryViewSchema),

  streamKycStatus: oc
    .route({ method: 'GET', path: '/compliance/kyc/stream' })
    .output(eventIterator(KycStatusUpdateSchema)),

  submitKyc: oc
    .route({ method: 'POST', path: '/compliance/kyc' })
    .input(SubmitKycInputSchema)
    .output(SubmitKycOutputSchema),

  kycWebhook: oc
    .route({ method: 'POST', path: '/compliance/kyc/webhook' })
    .input(z.record(z.string(), z.unknown()))
    .output(z.object({ ok: z.literal(true) })),
};
