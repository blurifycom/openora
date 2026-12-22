import { createDomainError, makeNotFoundError } from '@openora/core/server';
import type { ProviderFailureReason } from './provider-reason.service.js';

export const SupportChatPlayerNotFoundError = makeNotFoundError('Player');

export const SupportChatNotConfiguredError = createDomainError<[]>(
  'SupportChatNotConfiguredError',
  () => 'Support chat is not configured',
  { reason: 'not_configured' },
);

export const SupportChatUnavailableError = createDomainError<[]>(
  'SupportChatUnavailableError',
  () => 'Support chat is unavailable',
  { reason: 'unavailable' },
);

export const SupportChatLinkMissingError = createDomainError<[]>(
  'SupportChatLinkMissingError',
  () => 'Support chat could not be opened',
);

export const SupportTicketEmailNotVerifiedError = createDomainError<[]>(
  'SupportTicketEmailNotVerifiedError',
  () => 'Verify your email address before writing to support',
  { reason: 'email_not_verified' },
);

export const SupportChatSyncFailedError = createDomainError<[reason: ProviderFailureReason]>(
  'SupportChatSyncFailedError',
  (reason) => `support-chat provider failed: ${reason}`,
);

export const SupportHistoryNotConfiguredError = createDomainError<[]>(
  'SupportHistoryNotConfiguredError',
  () => 'Support history is not configured',
  { reason: 'not_configured' },
);
