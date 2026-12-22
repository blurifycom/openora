import { implement } from '@orpc/server';
import { getUserId, mapErrors, upstreamDownAs503, type OssContext } from '@openora/core/server';
import { socialContract } from '../contract/index.js';
import {
  SelfFriendRequestError,
  FriendRequestTargetNotFoundError,
  FriendRequestUnavailableError,
  FriendRequestsDisabledError,
  AlreadyFriendsError,
  RequestAlreadyPendingError,
  FriendRequestRefusedError,
  BlockedBySelfError,
  FriendshipNotFoundError,
  FriendRequestNotFoundError,
} from '../service/social.errors.js';
import { sendFriendRequest } from '../service/send-friend-request.service.js';
import { getRelationships, listFriends } from '../service/list-friends.service.js';
import { removeFriend } from '../service/remove-friendship.service.js';
import { listFriendRequests } from '../service/list-friend-requests.service.js';
import {
  acceptFriendRequest,
  declineFriendRequest,
  cancelFriendRequest,
} from '../service/answer-friend-request.service.js';
import { type SocialDeps } from '../service/friendships.service.js';

export function createSocialRouter(social: SocialDeps) {
  const os = implement(socialContract)
    .$context<OssContext>()
    .use(async ({ next }) => {
      try {
        return await next();
      } catch (err) {
        throw upstreamDownAs503(err);
      }
    });

  return os.router({
    sendFriendRequest: os.sendFriendRequest.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return mapErrors(
        {
          BAD_REQUEST: [SelfFriendRequestError],
          NOT_FOUND: [FriendRequestTargetNotFoundError],
          CONFLICT: [
            AlreadyFriendsError,
            RequestAlreadyPendingError,
            FriendRequestRefusedError,
            FriendRequestUnavailableError,
            FriendRequestsDisabledError,
            BlockedBySelfError,
          ],
        },
        () => sendFriendRequest(social, callerId, input.targetUserId),
      );
    }),

    getRelationships: os.getRelationships.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return getRelationships(social, callerId, input.userIds);
    }),

    listFriends: os.listFriends.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return listFriends(social, callerId, { page: input.page, limit: input.limit });
    }),

    removeFriend: os.removeFriend.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return mapErrors({ NOT_FOUND: [FriendshipNotFoundError] }, async () => {
        await removeFriend(social, callerId, input.targetUserId);
        return { success: true as const };
      });
    }),

    listFriendRequests: os.listFriendRequests.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return listFriendRequests(social, callerId, {
        direction: input.direction,
        page: input.page,
        limit: input.limit,
      });
    }),

    acceptFriendRequest: os.acceptFriendRequest.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return mapErrors({ NOT_FOUND: [FriendRequestNotFoundError] }, () =>
        acceptFriendRequest(social, callerId, input.friendshipId),
      );
    }),

    declineFriendRequest: os.declineFriendRequest.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return mapErrors({ NOT_FOUND: [FriendRequestNotFoundError] }, async () => {
        await declineFriendRequest(social, callerId, input.friendshipId);
        return { success: true as const };
      });
    }),

    cancelFriendRequest: os.cancelFriendRequest.handler(({ input, context }) => {
      const callerId = getUserId(context);
      return mapErrors({ NOT_FOUND: [FriendRequestNotFoundError] }, async () => {
        await cancelFriendRequest(social, callerId, input.friendshipId);
        return { success: true as const };
      });
    }),
  });
}
