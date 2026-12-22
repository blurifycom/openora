import type { AdminCaller } from '@openora/core/server';
import type { UpdateSportsbookConfigInput, SportsbookConfig } from '../../contract/index.js';
import { SportsbookConfigInvalidError } from './config.errors.js';
import type { ConfigDeps } from './config.types.js';
import { writeConfig } from './write-config.js';

export async function changeConfig(
  deps: ConfigDeps,
  input: UpdateSportsbookConfigInput,
  actor: AdminCaller,
): Promise<SportsbookConfig> {
  if (input.enabled && input.currencies.length === 0) {
    throw new SportsbookConfigInvalidError();
  }
  const { promotions, ...rest } = input;
  return writeConfig(deps, {
    actor,
    action: 'sportsbook.config.set',
    values: promotions === undefined ? rest : { ...rest, promotions },
    reason: null,
  });
}
