import { ACCOUNT_READER, SOCIAL_COMMANDS } from '@openora/core/contracts';
import {
  EVENT_BUS,
  DRIZZLE,
  once,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import { createSocialDeps } from './service/friendships.service.js';
import { dissolveFriendshipOnBlock } from './service/remove-friendship.service.js';
import { createSocialRouter } from './router/index.js';

export default {
  id: 'social',
  dependsOn: ['chat', 'identity'],
  register(ctx) {
    const socialDeps = once((c: TypedContainer<CoreTokenCatalog>) =>
      createSocialDeps(c.get(DRIZZLE), c.get(EVENT_BUS), c.get(ACCOUNT_READER)),
    );

    ctx.provide(SOCIAL_COMMANDS, () => ({ dissolveFriendshipOnBlock }));

    ctx.routers.add('social', (c) => createSocialRouter(socialDeps(c)));
  },
} as const satisfies Plugin<CoreTokenCatalog>;
