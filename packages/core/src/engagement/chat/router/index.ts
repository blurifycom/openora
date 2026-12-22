import { type AdminGuard } from '@openora/core/server';
import { roomRouter } from './room.router.js';
import { membershipRouter } from './membership.router.js';
import { messageRouter } from './message.router.js';
import { streamRouter } from './stream.router.js';
import { relationRouter } from './relation.router.js';
import { moderationRouter } from './moderation.router.js';
import { createChatOs, type ChatRouterDeps } from './shared.js';

export function createChatRouter({
  adminGuard,
  ...deps
}: ChatRouterDeps & { adminGuard: AdminGuard }) {
  const os = createChatOs();
  return os.router({
    ...roomRouter(os, deps, adminGuard),
    ...membershipRouter(os, deps, adminGuard),
    ...messageRouter(os, deps, adminGuard),
    ...streamRouter(os, deps),
    ...relationRouter(os, deps, adminGuard),
    ...moderationRouter(os, deps, adminGuard),
  });
}
