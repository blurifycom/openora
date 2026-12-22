import { createHash } from 'node:crypto';
import { type Cell, createCell } from '@openora/core/contracts';
import {
  InternalApiError,
  createLogger,
  type RequestSessionResolver,
  createTtlCache,
  type TtlCache,
  type AuthContext,
  type SessionOutcome,
  type InternalClient,
  SessionResolverWire,
  SESSION_RESOLVER_ROUTE,
} from '@openora/core/server';

const SESSION_CACHE_TTL_MS = 5_000;

const SESSION_CACHE_MAX_ENTRIES = 10_000;

const FAILURE_LOG_INTERVAL_MS = 30_000;

const SESSION_COOKIE_NAMES = new Set([
  'better-auth.session_token',
  '__Secure-better-auth.session_token',
]);

const sessionCookiesOf = (cookieHeader: string) =>
  cookieHeader
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => SESSION_COOKIE_NAMES.has(pair.slice(0, pair.indexOf('='))))
    .join('; ');

const credentialKey = (cookie: string, authorization: string) =>
  createHash('sha256').update(`${cookie}\0${authorization}`).digest('hex');

const isUnreachable = (err: unknown) => err instanceof InternalApiError && err.kind !== 'client';

const logger = createLogger('chat-remote-session');

type RemoteSessionResolverDeps = {
  client: InternalClient;
  now: () => number;
  cache: TtlCache<AuthContext, SessionOutcome>;
  purges: Cell<number>;
  failures: Cell<{ sinceLog: number; lastLoggedAt?: number }>;
};

type SessionCredentials = { cookie: string; authorization: string };

export type RemoteSessionResolver = RequestSessionResolver & {
  purgeUser: (userId: AuthContext['userId']) => void;
};

export function createRemoteSessionResolver(
  client: InternalClient,
  now: () => number = Date.now,
): RemoteSessionResolver {
  const deps: RemoteSessionResolverDeps = {
    client,
    now,
    cache: createTtlCache({
      ttlMs: SESSION_CACHE_TTL_MS,
      maxEntries: SESSION_CACHE_MAX_ENTRIES,
      now,
    }),
    purges: createCell(0),
    failures: createCell({ sinceLog: 0 }),
  };
  return {
    resolve: (headers) => resolve(deps, headers),
    purgeUser: (userId) => purgeUser(deps, userId),
  };
}

async function resolve(deps: RemoteSessionResolverDeps, headers: Headers): Promise<SessionOutcome> {
  const cookie = sessionCookiesOf(headers.get('cookie') ?? '');
  const authorization = headers.get('authorization') ?? '';
  if (!cookie && !authorization) {
    return {};
  }
  const key = credentialKey(cookie, authorization);
  const cached = deps.cache.get(key);
  if (cached) {
    return { auth: cached };
  }
  const joined = deps.cache.pending(key);
  if (joined) {
    return joined;
  }
  const call = askAndCache(deps, key, { cookie, authorization });
  deps.cache.track([key], call);
  return call;
}

function purgeUser(deps: RemoteSessionResolverDeps, userId: AuthContext['userId']) {
  deps.purges.set(deps.purges.get() + 1);
  deps.cache.deleteWhere((auth) => auth.userId === userId);
  deps.cache.clearPending();
}

async function askAndCache(
  deps: RemoteSessionResolverDeps,
  key: string,
  credentials: SessionCredentials,
) {
  const purgesBefore = deps.purges.get();
  const outcome = await ask(deps, credentials);
  if (outcome.auth && purgesBefore === deps.purges.get()) {
    deps.cache.set(key, outcome.auth);
  }
  return outcome;
}

async function ask(
  deps: RemoteSessionResolverDeps,
  { cookie, authorization }: SessionCredentials,
): Promise<SessionOutcome> {
  try {
    const reply = SessionResolverWire.output.parse(
      await deps.client.request('POST', SESSION_RESOLVER_ROUTE, {
        ...(cookie ? { cookie } : {}),
        ...(authorization ? { authorization } : {}),
      }),
    );
    return {
      ...(reply.auth ? { auth: reply.auth } : {}),
      ...(reply.sessionEndedReason ? { sessionEndedReason: reply.sessionEndedReason } : {}),
    };
  } catch (err) {
    noteFailure(deps, err);
    return isUnreachable(err) ? { unavailable: true } : {};
  }
}

function noteFailure({ now, failures }: RemoteSessionResolverDeps, err: unknown) {
  const at = now();
  const { sinceLog, lastLoggedAt } = failures.get();
  if (lastLoggedAt !== undefined && at - lastLoggedAt < FAILURE_LOG_INTERVAL_MS) {
    failures.set({ sinceLog: sinceLog + 1, lastLoggedAt });
    return;
  }
  logger.error(
    {
      err,
      kind: err instanceof InternalApiError ? err.kind : 'invalid_reply',
      suppressedSinceLastLog: sinceLog,
    },
    'identity could not resolve a session; the request is not authenticated',
  );
  failures.set({ sinceLog: 0, lastLoggedAt: at });
}
