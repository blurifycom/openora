import type { IdentityReader, User } from '@openora/core/contracts';
import { SportsbookPlayerNotFoundError } from './shared.errors.js';

export async function assertSportsbookPlayer(identity: IdentityReader, userId: User['id']) {
  if ((await identity.getPlayerIdByUserId(userId)) === null) {
    throw new SportsbookPlayerNotFoundError(userId);
  }
}
