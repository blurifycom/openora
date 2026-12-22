import { makeOwnershipError, makeConflictError, createDomainError } from '@openora/core/server';

export const ChatRoomOwnershipError = makeOwnershipError('ChatRoom', 'FORBIDDEN');

export const ChatRoomSlugConflictError = makeConflictError(
  'ChatRoomSlugConflictError',
  'A room with this slug already exists',
);

export const ChatRoomLimitReachedError = makeConflictError(
  { name: 'ChatRoomLimitReachedError', code: 'CONFLICT' },
  'Private room limit reached',
);

export const ChatRoomProtectedError = makeConflictError(
  'ChatRoomProtectedError',
  'This chat room is protected',
);

export const ChatRoomRuleNotFoundError = createDomainError(
  'ChatRoomRuleNotFoundError',
  (id: string) => `Chat room rule not found: ${id}`,
);

export const ChatRoomConfigurationNotFoundError = createDomainError(
  'ChatRoomConfigurationNotFoundError',
  (id: string) => `Chat room configuration not found: ${id}`,
);
