import { eq } from 'drizzle-orm';
import {
  type PlayEligibilityPort,
  type User,
  type PlayRefusal,
  playRefusalOf,
} from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { DrizzleService, type DrizzleDb } from '@openora/core/server';
import { user } from '../../schema/index.js';
import { isRgBlocked } from './assert-account-not-blocked.js';

const defaultPorts = new WeakSet<PlayEligibilityPort>();

export const isDefaultPlayEligibility = (port: PlayEligibilityPort): boolean =>
  defaultPorts.has(port);

export type PlayEligibilityService = ReturnType<typeof createPlayEligibilityService>;

export function createPlayEligibilityService(drizzle: DrizzleService) {
  async function isRestricted(userId: User['id'], tx?: unknown): Promise<boolean> {
    const db = (tx as DrizzleDb | undefined) ?? drizzle.db;
    const query = db
      .select({ rgBlocked: user.rgBlocked, rgBlockedUntil: user.rgBlockedUntil })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    const [row] = tx ? await query.for('share') : await query;
    if (!row) {
      return true;
    }
    return isRgBlocked(row);
  }

  async function checkPlay(userId: User['id'], tx?: unknown): Promise<PlayRefusal | null> {
    const db = (tx as DrizzleDb | undefined) ?? drizzle.db;
    const profileQuery = db
      .select({ status: player.status })
      .from(player)
      .where(eq(player.userId, userId))
      .limit(1);
    const [profile] = tx ? await profileQuery.for('share') : await profileQuery;
    const accountQuery = db
      .select({
        rgBlocked: user.rgBlocked,
        rgBlockedUntil: user.rgBlockedUntil,
        isActive: user.isActive,
        banned: user.banned,
        banExpires: user.banExpires,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    const [account] = tx ? await accountQuery.for('share') : await accountQuery;
    if (!account) {
      return 'account_inactive';
    }
    return playRefusalOf({
      ...account,
      banned: account.banned === true,
      status: profile?.status ?? null,
    });
  }

  const service = { isRestricted, checkPlay } satisfies PlayEligibilityPort;
  defaultPorts.add(service);
  return service;
}
