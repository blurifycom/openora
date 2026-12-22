import {
  type WithdrawalFailureReason,
  WITHDRAWAL_FAILURE_CODE_MAX,
  WITHDRAWAL_FAILURE_MESSAGE_MAX,
} from '@openora/core/contracts';

const VENDOR_STATUS_MAX = 64;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function providerText(value: unknown, max: number): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  const text = String(value)
    .replaceAll('\u0000', '')
    .trim()
    .slice(0, max)
    .replace(LONE_SURROGATE, '')
    .trim();
  return text || null;
}

export function recordedFailureReason(failure: unknown): WithdrawalFailureReason | null {
  const reason =
    typeof failure === 'object' && failure !== null && 'reason' in failure
      ? failure.reason
      : undefined;
  if (typeof reason !== 'object' || reason === null) {
    return null;
  }
  const code = providerText(
    'code' in reason ? reason.code : undefined,
    WITHDRAWAL_FAILURE_CODE_MAX,
  );
  if (code === null) {
    return null;
  }
  const message = 'message' in reason ? reason.message : undefined;
  return { code, message: providerText(message, WITHDRAWAL_FAILURE_MESSAGE_MAX) };
}

export function recordedVendorStatus(failure: unknown): string | null {
  const vendorStatus =
    typeof failure === 'object' && failure !== null && 'vendorStatus' in failure
      ? failure.vendorStatus
      : undefined;
  return providerText(vendorStatus, VENDOR_STATUS_MAX);
}
