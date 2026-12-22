import { ORPCError } from '@orpc/server';
import {
  createToken,
  AuthGuardReasonSchema,
  type Token,
  type AdminPermissionResolver,
  type AdminGrant,
  type AdminSecurityPolicy,
  type AccountReader,
  type IdentityReader,
  type ClientMeta,
} from '@openora/core/contracts';
import { DrizzleService, mapConcurrent } from '../db/index.js';
import { sql } from 'drizzle-orm';
import type { SessionResolver } from './session-resolver.js';
import { holdsGrant, isRoleName, type ResourceName, type ActionOf } from './permissions.js';
import type { OssContext, EventBus } from '../kernel/index.js';
import { createLogger } from '../kernel/logger.js';
import {
  extractClientMeta,
  throwIfSessionUnavailable,
  type AuthContext,
} from '../kernel/router-utils.js';
import {
  getCurrentClientMeta,
  noteGrantedPermission,
  noteGuardDenial,
} from '../kernel/request-context.js';

export const ADMIN_GUARD: Token<AdminGuard> = createToken('ADMIN_GUARD');

const logger = createLogger('admin-guard');

export type AdminCaller = { userId: string; role: string } & ClientMeta;

type GrantRequirement = { resource: string; action: string };

const GRANT_RESOLVE_CONCURRENCY = 10;

const canonicalUserId = (userId: string) => userId.toLowerCase();

const toHeaders = (raw: OssContext['request']['headers']) => {
  const headers = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined) {
      headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
  }
  return headers;
};

const sessionOf = (auth: AuthContext | undefined) =>
  auth && { userId: auth.userId, sessionId: auth.sessionId };

const heldRequirements = <T extends GrantRequirement>(
  role: string,
  grants: AdminGrant[] | null,
  requirements: readonly T[],
) => requirements.filter(({ resource, action }) => holdsGrant({ role, grants }, resource, action));

export type AdminGuardDeps = {
  drizzle: DrizzleService;
  sessions: Pick<SessionResolver, 'resolveSession'> | undefined;
  permissionResolver?: AdminPermissionResolver | undefined;
  events?: EventBus | undefined;
  identityReader?: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'> | undefined;
  securityPolicy?: AdminSecurityPolicy | undefined;
  accounts?: AccountReader | undefined;
};

export type AdminGuard = ReturnType<typeof createAdminGuard>;

async function enforce<R extends ResourceName>(
  deps: AdminGuardDeps,
  {
    userId: rawUserId,
    clientMeta: { ip, userAgent },
    permission,
    session,
  }: {
    userId: string;
    clientMeta: ClientMeta;
    permission: { resource: R; action: ActionOf<R> } | undefined;
    session?: { sessionId: string | null };
  },
): Promise<AdminCaller> {
  const { securityPolicy } = deps;
  const userId = canonicalUserId(rawUserId);
  const deniedResource = permission?.resource ?? 'admin';
  const deniedAction = permission?.action ?? 'access';

  const { account, granted } = await resolveAccess(deps, userId, permission ? [permission] : []);
  if (!account || !account.isActive || !account.isAdmin) {
    emitUnauthorized(deps, {
      userId,
      role: account?.role,
      resource: deniedResource,
      action: deniedAction,
      ip,
      userAgent,
    });
    throw noteGuardDenial(
      new ORPCError('FORBIDDEN', {
        message: 'Admin access required',
        data: { reason: AuthGuardReasonSchema.enum.admin_required },
      }),
    );
  }

  if (permission && granted.length === 0) {
    const { resource, action } = permission;
    emitUnauthorized(deps, { userId, role: account.role, resource, action, ip, userAgent });
    throw noteGuardDenial(
      new ORPCError('FORBIDDEN', {
        message: `Missing permission: ${String(resource)}:${String(action)}`,
        data: {
          reason: AuthGuardReasonSchema.enum.permission_denied,
          resource: String(resource),
          action: String(action),
        },
      }),
    );
  }

  if (securityPolicy) {
    const securityContext = { userId, sessionId: session?.sessionId ?? null, ip, userAgent };
    try {
      await securityPolicy.assertEnrolled(securityContext);
      if (session) {
        await securityPolicy.assertSessionIntact(securityContext);
      }
    } catch (error) {
      throw error instanceof ORPCError ? noteGuardDenial(error) : error;
    }
  }

  return { userId, role: account.role, ip, userAgent };
}

async function resolveAccess<T extends GrantRequirement>(
  deps: AdminGuardDeps,
  userId: string,
  requirements: readonly T[],
) {
  const account = await findAccount(deps, userId);
  if (!account?.isAdmin || requirements.length === 0) {
    return { account, granted: [] };
  }
  const grants = await resolveGrants(deps, userId);
  return { account, granted: heldRequirements(account.role, grants, requirements) };
}

async function activeRoles(
  { accounts, drizzle }: AdminGuardDeps,
  userIds: readonly string[],
): Promise<{ id: string; role: string }[]> {
  if (accounts) {
    const found = await accounts.getAccounts(userIds, { fresh: true });
    return [...found.values()]
      .filter((account) => account.isActive)
      .map((account) => ({ id: canonicalUserId(account.userId), role: account.role }));
  }
  const result = await drizzle.db.execute<{ id: string; role: string }>(
    sql`SELECT id, role FROM "user" WHERE is_active AND id = ANY(${sql.param([...userIds])}::uuid[])`,
  );
  return result.rows;
}

async function findAccount({ accounts, drizzle }: AdminGuardDeps, userId: string) {
  const row = accounts
    ? (await accounts.getAccounts([userId], { fresh: true })).get(userId)
    : await drizzle.db
        .execute<{ role: string; isActive: boolean }>(
          sql`SELECT role, is_active AS "isActive" FROM "user" WHERE id = ${userId} LIMIT 1`,
        )
        .then((result) => result.rows[0]);
  return row && { role: row.role, isActive: row.isActive, isAdmin: isRoleName(row.role) };
}

function resolveGrants(
  { permissionResolver }: AdminGuardDeps,
  userId: string,
): Promise<AdminGrant[] | null> {
  return permissionResolver ? permissionResolver.getGrants(userId) : Promise.resolve(null);
}

function emitUnauthorized(
  { events, identityReader }: AdminGuardDeps,
  {
    userId,
    role,
    resource,
    action,
    ip,
    userAgent,
  }: {
    userId: string;
    role: string | undefined;
    resource: string;
    action: string;
    ip: string | null;
    userAgent: string | null;
  },
) {
  void (async () => {
    const playerId =
      role === 'player' ? ((await identityReader?.getPlayerIdByUserIdSafe(userId)) ?? null) : null;
    try {
      events?.emit('identity.user.unauthorized_access', {
        userId,
        playerId,
        resource,
        action,
        ip,
        userAgent,
        role,
      });
    } catch (err) {
      logger.error({ err, userId, resource, action }, 'denial audit event failed');
    }
  })();
}

async function assertCaller<R extends ResourceName>(
  deps: AdminGuardDeps,
  context: unknown,
  resource?: R,
  action?: ActionOf<R>,
): Promise<AdminCaller> {
  const request = (context as { request?: OssContext['request'] }).request;
  if (!request || typeof request.headers !== 'object') {
    throw noteGuardDenial(
      new ORPCError('UNAUTHORIZED', {
        message: 'Missing request context',
        data: { reason: AuthGuardReasonSchema.enum.missing_request_context },
      }),
    );
  }

  const { ip, userAgent } = extractClientMeta(request.headers);

  const { sessions } = deps;
  const resolvedSession = sessions
    ? await sessions.resolveSession(toHeaders(request.headers))
    : sessionOf((context as { auth?: AuthContext }).auth);
  const userId = resolvedSession?.userId;
  if (!userId) {
    throwIfSessionUnavailable(context);
    const idleEnded = (context as { sessionEndedReason?: string }).sessionEndedReason;
    throw noteGuardDenial(
      new ORPCError('UNAUTHORIZED', {
        message: idleEnded ? 'Signed out after inactivity' : 'Authentication required',
        data: {
          reason: idleEnded
            ? AuthGuardReasonSchema.enum.session_idle_timeout
            : AuthGuardReasonSchema.enum.authentication_required,
        },
      }),
    );
  }

  const caller = await enforce(deps, {
    userId,
    clientMeta: { ip, userAgent },
    permission: resource !== undefined && action !== undefined ? { resource, action } : undefined,
    session: { sessionId: resolvedSession?.sessionId ?? null },
  });
  if (resource !== undefined && action !== undefined) {
    noteGrantedPermission({ userId, resource, action, ip, userAgent });
  }
  return caller;
}

async function filterGrantedUsers<T extends GrantRequirement>(
  deps: AdminGuardDeps,
  userIds: readonly string[],
  requirements: readonly T[],
): Promise<Map<string, T[]>> {
  if (userIds.length === 0 || requirements.length === 0) {
    return new Map();
  }
  const active = await activeRoles(deps, userIds);
  const admins = active.filter(({ role }) => isRoleName(role));
  const entries = await mapConcurrent(
    admins,
    GRANT_RESOLVE_CONCURRENCY,
    async ({ id, role }) =>
      [id, heldRequirements(role, await resolveGrants(deps, id), requirements)] as const,
  );
  return new Map(entries.filter(([, held]) => held.length > 0));
}

export function createAdminGuard(deps: AdminGuardDeps) {
  async function assert(context: unknown): Promise<AdminCaller>;
  async function assert<R extends ResourceName>(
    context: unknown,
    resource: R,
    action: ActionOf<R>,
  ): Promise<AdminCaller>;
  async function assert<R extends ResourceName>(
    context: unknown,
    resource?: R,
    action?: ActionOf<R>,
  ): Promise<AdminCaller> {
    return assertCaller(deps, context, resource, action);
  }

  async function assertUser<R extends ResourceName>(
    userId: string,
    resource: R,
    action: ActionOf<R>,
  ): Promise<AdminCaller> {
    return enforce(deps, {
      userId,
      clientMeta: { ip: null, userAgent: null },
      permission: { resource, action },
    });
  }

  async function filterGranted<T extends GrantRequirement>(
    userId: string,
    requirements: readonly T[],
  ): Promise<T[]> {
    const granted =
      (await filterGrantedUsers(deps, [userId], requirements)).get(canonicalUserId(userId)) ?? [];
    for (const { resource, action } of granted) {
      noteGrantedPermission({ userId, resource, action, ...getCurrentClientMeta() });
    }
    return granted;
  }

  async function assertSuperAdmin(
    context: unknown,
    subject: { resource: string; action: string } = { resource: 'admin', action: 'super-admin' },
  ): Promise<AdminCaller> {
    const caller = await assertCaller(deps, context);
    const isSuper = deps.permissionResolver
      ? await deps.permissionResolver.isSuperAdmin(caller.userId)
      : caller.role === 'admin';

    if (!isSuper) {
      emitUnauthorized(deps, { ...caller, resource: 'admin', action: 'super-admin' });
      throw noteGuardDenial(
        new ORPCError('FORBIDDEN', {
          message: 'Super admin access required',
          data: { reason: AuthGuardReasonSchema.enum.admin_required },
        }),
      );
    }
    noteGrantedPermission({
      userId: caller.userId,
      ...subject,
      ip: caller.ip,
      userAgent: caller.userAgent,
    });
    return caller;
  }

  function reportDenied<R extends ResourceName>(
    caller: AdminCaller,
    resource: R,
    action: ActionOf<R>,
  ) {
    emitUnauthorized(deps, { ...caller, resource, action });
  }

  return {
    assert,
    assertUser,
    filterGranted,
    filterGrantedUsers: <T extends GrantRequirement>(
      userIds: readonly string[],
      requirements: readonly T[],
    ) => filterGrantedUsers(deps, userIds, requirements),
    assertSuperAdmin,
    reportDenied,
  };
}
