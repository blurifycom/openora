import * as z from 'zod';
import { isAdultDateOfBirth, resolveMinPlayerAge } from '@openora/core/contracts';
import { type KycDeps, kycLogger } from '../kyc/deps.js';

const VendorDateOfBirthSchema = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .transform((value) => value.slice(0, 10));

export type VendorDateOfBirth = { dateOfBirth?: string; underage: boolean; unreadable: boolean };

export function readVendorDateOfBirth(
  deps: KycDeps,
  referenceId: string,
  raw: string | undefined,
): VendorDateOfBirth {
  if (raw === undefined) {
    return { underage: false, unreadable: false };
  }
  const parsed = VendorDateOfBirthSchema.safeParse(raw);
  if (!parsed.success) {
    kycLogger.warn({ referenceId }, 'KYC vendor date of birth is not an ISO date');
    return { underage: false, unreadable: true };
  }
  return {
    dateOfBirth: parsed.data,
    underage: !isAdultDateOfBirth(
      parsed.data,
      new Date(),
      resolveMinPlayerAge(deps.platformConfig),
    ),
    unreadable: false,
  };
}
