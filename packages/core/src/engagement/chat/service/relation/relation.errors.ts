import { createDomainError } from '@openora/core/server';

export const ChatSelfBlockError = createDomainError(
  { name: 'ChatSelfBlockError', code: 'BAD_REQUEST' },
  () => 'You cannot block yourself',
);

export const ChatSelfIgnoreError = createDomainError(
  { name: 'ChatSelfIgnoreError', code: 'BAD_REQUEST' },
  () => 'You cannot ignore yourself',
);
