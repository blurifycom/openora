import { eq } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import type { SportsbookConfig } from '../../contract/index.js';
import { sportsbookConfig } from '../../schema/index.js';
import { toConfig } from './config.mappers.js';
import type { ConfigDeps } from './config.types.js';

export const SINGLETON_KEY = 'global';

export async function readConfig(
  deps: ConfigDeps,
  db: DrizzleDb | DrizzleTx = deps.drizzle.db,
): Promise<SportsbookConfig> {
  const [row] = await db
    .select()
    .from(sportsbookConfig)
    .where(eq(sportsbookConfig.singletonKey, SINGLETON_KEY));
  return toConfig(row);
}
