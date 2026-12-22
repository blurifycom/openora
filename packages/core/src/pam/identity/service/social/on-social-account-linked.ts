import type { User, SocialProvider } from '@openora/core/contracts';
import { getCurrentClientMeta } from '@openora/core/server';
import type { IdentityDeps } from '../shared/deps.js';

export async function onSocialAccountLinked(
  deps: IdentityDeps,
  {
    userId,
    provider,
  }: {
    userId: User['id'];
    provider: SocialProvider;
  },
) {
  const { ip, userAgent } = getCurrentClientMeta();
  deps.events.emit('identity.social_account.linked', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    provider,
    ip,
    userAgent,
  });
}
