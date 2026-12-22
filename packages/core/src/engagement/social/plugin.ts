import { ACCOUNT_READER, SOCIAL_COMMANDS } from '@openora/core/contracts';
import {
  EVENT_BUS,
  DRIZZLE,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import { createSocialDeps, type SocialDeps } from './service/friendships.service.js';
import { dissolveFriendshipOnBlock } from './service/remove-friendship.service.js';
import { createSocialRouter } from './router/index.js';

export default {
  id: 'social',
  dependsOn: ['chat', 'identity'],
  register(ctx) {
    let svc: SocialDeps | null = null;
    const socialService = (c: TypedContainer<CoreTokenCatalog>) =>
      (svc ??= createSocialDeps(c.get(DRIZZLE), c.get(EVENT_BUS), c.get(ACCOUNT_READER)));

    ctx.provide(SOCIAL_COMMANDS, () => ({ dissolveFriendshipOnBlock }));

    ctx.routers.add('social', (c) => createSocialRouter(socialService(c)));
  },
} as const satisfies Plugin<CoreTokenCatalog>;
