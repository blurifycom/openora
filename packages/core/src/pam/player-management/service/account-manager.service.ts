import { eq, and, sql, inArray, ilike, asc, isNotNull, type SQL } from 'drizzle-orm';
import type {
  AccountManagerIneligibleReason,
  AuditWritePort,
  Player,
  User,
  AccountManager,
} from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import {
  roles,
  type DrizzleService,
  type EventBus,
  type AdminGuard,
  type AdminCaller,
  findOneOrThrow,
  likeContains,
  type DrizzleTx,
} from '@openora/core/server';
import type { AccountManagerCandidate, AssignedAccountManager } from '../contract/index.js';
import { PlayerNotFoundError, AccountManagerIneligibleError } from './player-management.errors.js';

const PLAYER_VIEW = [{ resource: 'player', action: 'view' }] as const;

const CANDIDATE_BATCH_SIZE = 100;

const STAFF_ROLES = Object.keys(roles);

const MANAGER_COLUMNS = { userId: user.id, name: user.name, isActive: user.isActive };

export function accountIneligibility(account: {
  role: string;
  isActive: boolean;
}): AccountManagerIneligibleReason | null {
  if (account.role === 'player') {
    return 'not_eligible';
  }
  return account.isActive ? null : 'inactive';
}

export type AccountManagerDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  adminGuard: AdminGuard;
};

export async function setAccountManager(
  deps: AccountManagerDeps,
  playerId: Player['id'],
  accountManagerId: User['id'] | null,
  caller: AdminCaller,
): Promise<{ accountManager: AccountManager | null }> {
  const holdsView = accountManagerId !== null && (await holdsPlayerView(deps, accountManagerId));
  await deps.drizzle.db.transaction(async (tx) => {
    const locked = findOneOrThrow(
      await tx
        .select({ userId: player.userId, accountManagerId: player.accountManagerId })
        .from(player)
        .where(eq(player.id, playerId))
        .for('update'),
      new PlayerNotFoundError(playerId),
    );
    const nextId =
      accountManagerId === null ? null : await lockEligibleManager(tx, accountManagerId, holdsView);
    if (locked.accountManagerId === nextId) {
      return;
    }
    await tx.update(player).set({ accountManagerId: nextId }).where(eq(player.id, playerId));
    await deps.audit.recordInTransaction(tx, {
      actorType: 'admin',
      actorId: caller.userId,
      action: 'admin.player.account_manager_changed',
      resourceType: 'player',
      resourceId: playerId,
      before: { accountManagerId: locked.accountManagerId },
      after: { accountManagerId: nextId },
      ip: caller.ip,
      userAgent: caller.userAgent,
    });
    await deps.events.emitInTransaction(tx, 'player.account_manager.changed', {
      playerId,
      userId: locked.userId,
      previousAccountManagerId: locked.accountManagerId,
      accountManagerId: nextId,
      actorId: caller.userId,
    });
  });
  return { accountManager: await readManager(deps, eq(player.id, playerId)) };
}

export async function listAccountManagerCandidates(
  deps: AccountManagerDeps,
  search: string | undefined,
  limit: number,
) {
  const where = and(
    sql`${user.role} <> 'player'`,
    inArray(user.role, STAFF_ROLES),
    eq(user.isActive, true),
    search ? ilike(user.name, likeContains(search)) : undefined,
  );
  return eligibleCandidates(deps, where, { limit, offset: 0 });
}

async function eligibleCandidates(
  deps: AccountManagerDeps,
  where: SQL | undefined,
  { limit, offset }: { limit: number; offset: number },
): Promise<AccountManagerCandidate[]> {
  const batch = await deps.drizzle.db
    .select({ userId: user.id, name: user.name, email: user.email })
    .from(user)
    .where(where)
    .orderBy(asc(user.name), asc(user.id))
    .limit(CANDIDATE_BATCH_SIZE)
    .offset(offset);
  const granted = await deps.adminGuard.filterGrantedUsers(
    batch.map(({ userId }) => userId),
    PLAYER_VIEW,
  );
  const eligible = batch.filter(({ userId }) => granted.has(userId)).slice(0, limit);
  if (eligible.length === limit || batch.length < CANDIDATE_BATCH_SIZE) {
    return eligible;
  }
  const rest = await eligibleCandidates(deps, where, {
    limit: limit - eligible.length,
    offset: offset + CANDIDATE_BATCH_SIZE,
  });
  return [...eligible, ...rest];
}

export async function listAssignedAccountManagers(
  deps: AccountManagerDeps,
): Promise<AssignedAccountManager[]> {
  const db = deps.drizzle.db;
  return db
    .select({ ...MANAGER_COLUMNS, email: user.email })
    .from(user)
    .where(
      and(
        sql`${user.role} <> 'player'`,
        inArray(
          user.id,
          db
            .select({ id: player.accountManagerId })
            .from(player)
            .where(isNotNull(player.accountManagerId)),
        ),
      ),
    )
    .orderBy(asc(user.name), asc(user.id));
}

async function lockEligibleManager(
  tx: DrizzleTx,
  userId: User['id'],
  holdsView: boolean,
): Promise<User['id']> {
  const [account] = await tx
    .select({ id: user.id, role: user.role, isActive: user.isActive })
    .from(user)
    .where(eq(user.id, userId))
    .for('share');
  if (!account) {
    throw new AccountManagerIneligibleError('unknown');
  }
  const reason = accountIneligibility(account) ?? (holdsView ? null : 'not_eligible');
  if (reason) {
    throw new AccountManagerIneligibleError(reason);
  }
  return account.id;
}

export async function getAccountManagerByPlayerUserId(
  deps: AccountManagerDeps,
  userId: User['id'],
): Promise<AccountManager | null> {
  return readManager(deps, eq(player.userId, userId));
}

async function readManager(deps: AccountManagerDeps, where: SQL): Promise<AccountManager | null> {
  const [row] = await deps.drizzle.db
    .select(MANAGER_COLUMNS)
    .from(player)
    .innerJoin(user, eq(user.id, player.accountManagerId))
    .where(where)
    .limit(1);
  return row ?? null;
}

async function holdsPlayerView(deps: AccountManagerDeps, userId: User['id']): Promise<boolean> {
  return (await deps.adminGuard.filterGranted(userId, PLAYER_VIEW)).length > 0;
}
