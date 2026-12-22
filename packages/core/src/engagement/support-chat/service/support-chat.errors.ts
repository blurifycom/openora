import { createDomainError, makeNotFoundError } from '@openora/core/server';
import type { ProviderFailureReason } from './provider-reason.service.js';

export const SupportChatPlayerNotFoundError = makeNotFoundError('Player', 'NOT_FOUND');

export const SupportChatNotConfiguredError = createDomainError<[]>(
  { name: 'SupportChatNotConfiguredError', code: 'SERVICE_UNAVAILABLE' },
  () => 'Support chat is not configured',
  { reason: 'not_configured' },
);

export const SupportChatUnavailableError = createDomainError<[]>(
  { name: 'SupportChatUnavailableError', code: 'SERVICE_UNAVAILABLE' },
  () => 'Support chat is unavailable',
  { reason: 'unavailable' },
);

export const SupportChatLinkMissingError = createDomainError<[]>(
  { name: 'SupportChatLinkMissingError', code: 'INTERNAL_SERVER_ERROR' },
  () => 'Support chat could not be opened',
);

export const SupportTicketEmailNotVerifiedError = createDomainError<[]>(
  { name: 'SupportTicketEmailNotVerifiedError', code: 'FORBIDDEN' },
  () => 'Verify your email address before writing to support',
  { reason: 'email_not_verified' },
);

export const SupportChatSyncFailedError = createDomainError<[reason: ProviderFailureReason]>(
  'SupportChatSyncFailedError',
  (reason) => `support-chat provider failed: ${reason}`,
);

export const SupportContextNotSettledError = createDomainError<[rounds: number]>(
  'SupportContextNotSettledError',
  (rounds) => `support context still changing after ${rounds} extra sync rounds`,
);

export const SupportHistoryNotConfiguredError = createDomainError<[]>(
  { name: 'SupportHistoryNotConfiguredError', code: 'SERVICE_UNAVAILABLE' },
  () => 'Support history is not configured',
  { reason: 'not_configured' },
);
