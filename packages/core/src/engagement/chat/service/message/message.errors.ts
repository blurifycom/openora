import { createDomainError } from '@openora/core/server';

export const ChatMessageBlockedError = createDomainError(
  'ChatMessageBlockedError',
  () => 'Message blocked: it contains prohibited language',
);

export const ChatAttachmentRejectedError = createDomainError(
  'ChatAttachmentRejectedError',
  (reason: string) => `Attachment rejected: ${reason}`,
);
