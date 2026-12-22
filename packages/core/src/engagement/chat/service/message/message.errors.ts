import { createDomainError } from '@openora/core/server';

export const ChatMessageBlockedError = createDomainError(
  { name: 'ChatMessageBlockedError', code: 'BAD_REQUEST' },
  () => 'Message blocked: it contains prohibited language',
);

export const ChatAttachmentRejectedError = createDomainError(
  { name: 'ChatAttachmentRejectedError', code: 'BAD_REQUEST' },
  (reason: string) => `Attachment rejected: ${reason}`,
);
