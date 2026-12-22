import { type Uuid, type IdentityReader, leaderboardNamesOf } from '@openora/core/contracts';

export async function withUsernames<T extends { userId: Uuid }>(
  identity: IdentityReader,
  rows: readonly T[],
): Promise<(T & { username: string })[]> {
  const names = await leaderboardNamesOf(
    identity,
    rows.map((row) => row.userId),
  );
  return rows.flatMap((row) => {
    const name = names.get(row.userId);
    return name ? [{ ...row, username: name.username }] : [];
  });
}
