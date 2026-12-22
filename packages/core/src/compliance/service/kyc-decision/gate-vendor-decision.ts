import type { KycVendorStatus, KycCheckResult, KycStatus } from '@openora/core/contracts';
import { UNDERAGE_REASON } from '../kyc-submission/is-standing-kyc-verification.js';
import type { VendorDateOfBirth } from './vendor-date-of-birth.js';

function mapVendorStatus(vendor: KycVendorStatus) {
  switch (vendor) {
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
    case 'pending':
      return 'pending';
    case 'not_started':
      return 'not_started';
  }
}

const UNREADABLE_DATE_OF_BIRTH_REASON = 'date_of_birth_unreadable';

const NO_STEPS_RESOLVED_CHECK: KycCheckResult = { step: 'workflow', status: 'unknown' };

function findIncompleteCheck(checks?: KycCheckResult[]): KycCheckResult | undefined {
  if (checks === undefined) {
    return undefined;
  }
  if (checks.length === 0) {
    return NO_STEPS_RESOLVED_CHECK;
  }
  return checks.find((check) => check.status !== 'approved');
}

function describeIncompleteCheck(check: KycCheckResult): string {
  return `Vendor reported approved but "${check.step}" has not reached a successful state (status: ${check.status})`;
}

export function gateVendorDecision(
  vendorStatus: KycVendorStatus,
  checks: KycCheckResult[] | undefined,
  dob: VendorDateOfBirth,
): { status: KycStatus; reason?: string } {
  if (dob.underage) {
    return { status: 'rejected', reason: UNDERAGE_REASON };
  }
  const status = mapVendorStatus(vendorStatus);
  if (status !== 'approved') {
    return { status };
  }
  const incompleteCheck = findIncompleteCheck(checks);
  if (incompleteCheck) {
    return { status: 'resubmission_requested', reason: describeIncompleteCheck(incompleteCheck) };
  }
  if (dob.unreadable) {
    return { status: 'resubmission_requested', reason: UNREADABLE_DATE_OF_BIRTH_REASON };
  }
  return { status };
}
