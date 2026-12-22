import { createDomainError, makeNotFoundError, makeConflictError } from '@openora/core/server';

export const SelfFriendRequestError = createDomainError(
  'SelfFriendRequestError',
  () => 'You cannot send a friend request to yourself',
);

export const FriendRequestTargetNotFoundError = makeNotFoundError('Player');

export const FriendRequestUnavailableError = makeConflictError(
  'FRIEND_REQUEST_UNAVAILABLE',
  'This player cannot receive friend requests right now',
);

export const FriendRequestsDisabledError = makeConflictError(
  'FriendRequestsDisabledError',
  'This player does not accept friend requests',
  { code: 'FRIEND_REQUESTS_DISABLED' },
);

export const BlockedBySelfError = makeConflictError(
  'BLOCKED_BY_SELF',
  'You have blocked this player - unblock them first',
);

export const AlreadyFriendsError = makeConflictError(
  'ALREADY_FRIENDS',
  'You are already friends with this player',
);

export const RequestAlreadyPendingError = makeConflictError(
  'REQUEST_ALREADY_PENDING',
  'A friend request to this player is already pending',
);

export const FriendRequestRefusedError = makeConflictError(
  'FRIEND_REQUEST_REFUSED',
  'This friend request was refused',
);

export const FriendshipNotFoundError = makeNotFoundError('Friendship');

export const FriendRequestNotFoundError = makeNotFoundError('FriendRequest');
