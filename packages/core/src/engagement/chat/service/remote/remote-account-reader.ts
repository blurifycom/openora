import {
  type AccountReader,
  type Account,
  type AccountReadOptions,
  type PlayerMatch,
  AccountReaderWire,
  ACCOUNT_READER_ROUTES,
  type PlayerSearch,
  type Player,
  ACCOUNTS_BATCH_MAX,
} from '@openora/core/contracts';
import { TtlCache, type InternalClient, mapConcurrent } from '@openora/core/server';

const ACCOUNT_CACHE_TTL_MS = 30_000;

const ACCOUNT_CACHE_MAX_ENTRIES = 10_000;

const BATCH_CONCURRENCY = 4;

type RemoteAccountReaderDeps = {
  client: InternalClient;
  cache: TtlCache<Account, Map<string, Account>>;
};

async function getAccounts(
  deps: RemoteAccountReaderDeps,
  userIds: readonly string[],
  options: AccountReadOptions = {},
): Promise<Map<string, Account>> {
  const uncached = options.fresh || options.playEligibility;
  const lookups = [...new Set(userIds.map((userId) => userId.toLowerCase()))].map((id) => ({
    id,
    cached: uncached ? undefined : deps.cache.get(id),
    inFlight: uncached ? undefined : deps.cache.pending(id),
  }));
  const missing = lookups
    .filter((lookup) => !lookup.cached && !lookup.inFlight)
    .map(({ id }) => id);
  const joined = lookups.flatMap(({ id, cached, inFlight }) =>
    !cached && inFlight ? [[id, inFlight] as const] : [],
  );
  const fetched = fetch(deps, missing, options.playEligibility);
  if (!uncached) {
    deps.cache.track(missing, fetched);
  }
  const found = new Map<string, Account>([
    ...lookups.flatMap(({ id, cached }) => (cached ? [[id, cached] as const] : [])),
    ...(await fetched),
  ]);
  for (const [id, pending] of joined) {
    const account = (await pending).get(id);
    if (account) {
      found.set(id, account);
    }
  }
  return new Map(
    userIds.flatMap((userId) => {
      const account = found.get(userId.toLowerCase());
      return account ? [[userId, account] as const] : [];
    }),
  );
}

async function findPlayerByUsername(
  deps: RemoteAccountReaderDeps,
  username: string,
): Promise<PlayerMatch | null> {
  const reply = AccountReaderWire.byUsername.output.parse(
    await deps.client.request('POST', ACCOUNT_READER_ROUTES.byUsername, { username }),
  );
  return reply.account;
}

async function searchPlayers(
  deps: RemoteAccountReaderDeps,
  search: PlayerSearch,
): Promise<PlayerMatch[]> {
  const reply = AccountReaderWire.search.output.parse(
    await deps.client.request('POST', ACCOUNT_READER_ROUTES.search, search),
  );
  return reply.accounts;
}

async function findUserIdByPlayerId(
  deps: RemoteAccountReaderDeps,
  playerId: Player['id'],
): Promise<string | null> {
  const reply = AccountReaderWire.byPlayer.output.parse(
    await deps.client.request('POST', ACCOUNT_READER_ROUTES.byPlayer, { playerId }),
  );
  return reply.userId;
}

async function fetch(
  deps: RemoteAccountReaderDeps,
  ids: readonly string[],
  playEligibility?: boolean,
): Promise<Map<string, Account>> {
  if (ids.length === 0) {
    return new Map();
  }
  const batches = Array.from({ length: Math.ceil(ids.length / ACCOUNTS_BATCH_MAX) }, (_, i) =>
    ids.slice(i * ACCOUNTS_BATCH_MAX, (i + 1) * ACCOUNTS_BATCH_MAX),
  );
  const replies = await mapConcurrent(batches, BATCH_CONCURRENCY, async (batch) =>
    AccountReaderWire.accounts.output.parse(
      await deps.client.request('POST', ACCOUNT_READER_ROUTES.accounts, {
        userIds: batch,
        playEligibility,
      }),
    ),
  );
  const requested = new Set(ids);
  const accounts = new Map<string, Account>();
  for (const account of replies.flatMap((reply) => reply.accounts)) {
    const key = account.userId.toLowerCase();
    if (requested.has(key)) {
      accounts.set(key, account);
      deps.cache.set(key, account);
    }
  }
  return accounts;
}

export function createRemoteAccountReader(client: InternalClient, now: () => number = Date.now) {
  const deps: RemoteAccountReaderDeps = {
    client,
    cache: createTtlCache({
      ttlMs: ACCOUNT_CACHE_TTL_MS,
      maxEntries: ACCOUNT_CACHE_MAX_ENTRIES,
      now,
    }),
  };
  return {
    getAccounts: (userIds: readonly string[], options?: AccountReadOptions) =>
      getAccounts(deps, userIds, options),
    findPlayerByUsername: (username: string) => findPlayerByUsername(deps, username),
    searchPlayers: (search: PlayerSearch) => searchPlayers(deps, search),
    findUserIdByPlayerId: (playerId: Player['id']) => findUserIdByPlayerId(deps, playerId),
  } satisfies AccountReader;
}

export type RemoteAccountReader = ReturnType<typeof createRemoteAccountReader>;
