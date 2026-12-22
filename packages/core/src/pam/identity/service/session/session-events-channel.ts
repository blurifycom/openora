import type { Session, User } from '../../schema/index.js';

export function sessionEventsChannel(userId: User['id']): string {
  return `identity:session-events:${userId}`;
}

export type SessionEventsPush =
  | { type: 'revoked-all'; exceptSessionId?: Session['id'] }
  | { type: 'session-revoked'; sessionId: Session['id'] }
  | { type: 'unlocked' };
