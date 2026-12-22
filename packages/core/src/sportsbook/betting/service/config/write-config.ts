import { isDeepStrictEqual } from 'node:util';
import { type AdminCaller, findOneOrThrow } from '@openora/core/server';
import type { SportsbookConfig } from '../../contract/index.js';
import { type SportsbookConfigRow, sportsbookConfig } from '../../schema/index.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { SportsbookConfigNotFoundError } from './config.errors.js';
import { toConfig } from './config.mappers.js';
import type { ConfigDeps } from './config.types.js';
import { readConfig, SINGLETON_KEY } from './read-config.js';

export async function writeConfig(
  deps: ConfigDeps,
  {
    actor,
    action,
    values,
    reason,
  }: {
    actor: AdminCaller;
    action: 'sportsbook.config.set' | 'sportsbook.config.suspended' | 'sportsbook.config.resumed';
    values: Partial<Omit<SportsbookConfigRow, 'id' | 'singletonKey' | 'createdAt' | 'updatedAt'>>;
    reason: string | null;
  },
): Promise<SportsbookConfig> {
  return deps.drizzle.db.transaction(async (tx) => {
    await sportsbookLocks.lockConfig(tx, 'exclusive');
    const before = await readConfig(deps, tx);
    const unchanged =
      before.updatedAt !== null &&
      isDeepStrictEqual(
        Object.fromEntries(Object.entries(before).filter(([key]) => Object.hasOwn(values, key))),
        values,
      );
    if (unchanged) {
      return before;
    }
    const rows = await tx
      .insert(sportsbookConfig)
      .values({ singletonKey: SINGLETON_KEY, ...values, updatedBy: actor.userId })
      .onConflictDoUpdate({
        target: sportsbookConfig.singletonKey,
        set: { ...values, updatedBy: actor.userId },
      })
      .returning();
    const row = findOneOrThrow(rows, new SportsbookConfigNotFoundError(SINGLETON_KEY));
    const after = toConfig(row);
    await deps.audit.recordInTransaction(tx, {
      actorId: actor.userId,
      actorType: 'admin',
      action,
      resourceType: 'sportsbook_config',
      resourceId: row.id,
      before,
      after: reason === null ? after : { ...after, reason },
      ip: actor.ip,
      userAgent: actor.userAgent,
    });
    return after;
  });
}
