import type { SportsbookSessionRow } from '../../schema/index.js';

export function isLiveSession(
  session: SportsbookSessionRow | undefined,
  provider: SportsbookSessionRow['provider'],
  now = new Date(),
): session is SportsbookSessionRow {
  return (
    session !== undefined &&
    session.provider === provider &&
    session.revokedAt === null &&
    session.expiresAt > now
  );
}
