import * as z from 'zod';
import { CountryCodeSchema } from '@openora/core/contracts';

export const KYC_DOCUMENT_TYPES = ['passport', 'drivers_license', 'national_id'] as const;

export const KYC_TRIGGERED_BY = [
  'submission',
  'reverify_threshold',
  'manual',
  'exemption',
] as const;

export const KYC_UNAPPLIED_REASONS = ['unknown_reference', 'processing_failed'] as const;

export const KYC_UNAPPLIED_VISIBLE_DAYS = 30;

export const KycUnappliedReasonSchema = z.enum(KYC_UNAPPLIED_REASONS);

export const KycDocumentTypeSchema = z.enum(KYC_DOCUMENT_TYPES);

export const KycTriggeredBySchema = z.enum(KYC_TRIGGERED_BY);

export const GeoRuleCountryCodesSchema = z.array(CountryCodeSchema).min(1).max(250);
