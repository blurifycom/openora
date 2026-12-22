import type { AdminCaller } from '@openora/core/server';
import type { SportsbookConfig } from '../../contract/index.js';
import type { ConfigDeps } from './config.types.js';
import { writeConfig } from './write-config.js';

export async function setSportsbookSuspended(
  deps: ConfigDeps,
  suspended: boolean,
  reason: string,
  actor: AdminCaller,
): Promise<SportsbookConfig> {
  return writeConfig(deps, {
    actor,
    action: suspended ? 'sportsbook.config.suspended' : 'sportsbook.config.resumed',
    values: { suspended },
    reason,
  });
}
