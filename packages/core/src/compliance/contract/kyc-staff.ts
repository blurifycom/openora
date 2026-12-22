import * as z from 'zod';
import {
  UuidSchema,
  KycTierSchema,
  BoundedReasonSchema,
  KycStatusSchema,
  NonEmptyReasonSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';
import { KycVerificationSchema } from './kyc.js';

export const RequestKycResubmissionInputSchema = z.object({
  userId: UuidSchema,
  tier: KycTierSchema,
  reason: BoundedReasonSchema,
});

export type RequestKycResubmissionInput = z.infer<typeof RequestKycResubmissionInputSchema>;

export const KycOverrideStatusSchema = KycStatusSchema.exclude(['verified', 'manually_overridden']);

export type KycOverrideStatus = z.infer<typeof KycOverrideStatusSchema>;

export const OverrideKycStatusInputSchema = z.object({
  userId: UuidSchema,
  tier: KycTierSchema,
  status: KycOverrideStatusSchema,
  reason: NonEmptyReasonSchema,
});

export type OverrideKycStatusInput = z.infer<typeof OverrideKycStatusInputSchema>;

const MAX_BULK_KYC_APPROVE_USERS = 100;

export const BulkApproveKycInputSchema = z.object({
  userIds: z
    .array(UuidSchema)
    .min(1)
    .max(MAX_BULK_KYC_APPROVE_USERS)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'userIds must be unique' }),
  reason: NonEmptyReasonSchema,
  tier: KycTierSchema,
});

export type BulkApproveKycInput = z.infer<typeof BulkApproveKycInputSchema>;

export const BulkApproveKycResultSchema = z.object({
  userId: UuidSchema,
  success: z.boolean(),
  error: z.string().nullable(),
});

export type BulkApproveKycResult = z.infer<typeof BulkApproveKycResultSchema>;

export const BulkApproveKycOutputSchema = z.object({
  results: z.array(BulkApproveKycResultSchema),
});

export type BulkApproveKycOutput = z.infer<typeof BulkApproveKycOutputSchema>;

export const kycStaffContract = {
  requestKycResubmission: oc
    .route({ method: 'POST', path: '/compliance/players/{userId}/kyc/resubmit' })
    .input(RequestKycResubmissionInputSchema)
    .output(KycVerificationSchema),

  overrideKycStatus: oc
    .route({ method: 'POST', path: '/compliance/players/{userId}/kyc/override' })
    .input(OverrideKycStatusInputSchema)
    .output(KycVerificationSchema),

  bulkApproveKyc: oc
    .route({ method: 'POST', path: '/compliance/kyc/bulk-approve' })
    .input(BulkApproveKycInputSchema)
    .output(BulkApproveKycOutputSchema),
};
