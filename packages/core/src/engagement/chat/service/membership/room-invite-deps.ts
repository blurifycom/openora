import {
  type AccountReader,
  type PlayEligibilityPort,
  type IdentityReader,
  playerIdsOf,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';
import { chatLogger } from '../shared/chat-logger.js';
import type { MembershipDeps } from '../shared/deps.js';

export type RoomInviteDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  accounts: AccountReader;
  membership: MembershipDeps;
  playEligibility?: PlayEligibilityPort;
  identityReader: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'>;
};

export function createRoomInviteDeps(
  drizzle: DrizzleService,
  events: EventBus,
  accounts: AccountReader,
  membership: MembershipDeps,
  playEligibility?: PlayEligibilityPort,
): RoomInviteDeps {
  return {
    drizzle,
    events,
    accounts,
    membership,
    playEligibility,
    identityReader: playerIdsOf(accounts, chatLogger),
  };
}
