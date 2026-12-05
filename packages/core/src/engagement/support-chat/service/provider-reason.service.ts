import {
  SupportChatProviderError,
  SupportHistoryFailureReasonSchema,
  SupportHistoryProviderError,
  type SupportHistoryFailureReason,
  type SupportHistoryUnavailableReason,
} from '@openora/core/contracts';

export type ProviderFailureReason =
  | SupportHistoryFailureReason
  | 'unlisted reason'
  | 'unexpected adapter error';

export const reasonOf = (err: unknown): ProviderFailureReason => {
  try {
    if (!(err instanceof SupportHistoryProviderError || err instanceof SupportChatProviderError)) {
      return 'unexpected adapter error';
    }
    const listed = SupportHistoryFailureReasonSchema.safeParse(err.reason);
    return listed.success ? listed.data : 'unlisted reason';
  } catch {
    return 'unexpected adapter error';
  }
};

export type UnavailableCause =
  | ProviderFailureReason
  | 'malformed answer'
  | `answered an item that is not a ${'ticket' | 'chat'}`;

export const unavailableReasonOf = (cause: UnavailableCause): SupportHistoryUnavailableReason => {
  const listed = SupportHistoryFailureReasonSchema.safeParse(cause);
  if (listed.success) {
    return listed.data;
  }
  return cause === 'unlisted reason' || cause === 'unexpected adapter error'
    ? 'unexpected'
    : 'bad_response';
};
