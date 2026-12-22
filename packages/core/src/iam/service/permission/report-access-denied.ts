import {
  type AdminGrant,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  MINUTE_MS,
} from '@openora/core/contracts';
import {
  type PermissionLevel,
  actionsOf,
  readActionsOf,
  isLevelSufficient,
} from '@openora/core/server';
import { callerGrants, emitDenied } from '../shared/assert-super-admin.js';
import type { IamDeps, Caller } from '../shared/deps.js';

function levelOf(resource: string, actions: ReadonlySet<string>): PermissionLevel | null {
  const all = actionsOf(resource);
  if (!all) {
    return null;
  }
  if (all.every((a) => actions.has(a))) {
    return 'read_write';
  }
  const read = readActionsOf(all);
  return read.length > 0 && read.every((a) => actions.has(a)) ? 'read' : 'no_access';
}

export function grantsToLevelMap(grants: readonly AdminGrant[]): Record<string, PermissionLevel> {
  const byResource = grants.reduce(
    (held, { resource, action }) =>
      held.set(resource, (held.get(resource) ?? new Set<string>()).add(action)),
    new Map<string, Set<string>>(),
  );
  return Object.fromEntries(
    [...byResource].flatMap(([resource, actions]) => {
      const level = levelOf(resource, actions);
      return level ? [[resource, level]] : [];
    }),
  );
}

export async function reportAccessDenied(
  deps: IamDeps,
  input: {
    resource: string;
    level: PermissionLevel;
    caller: Caller;
  },
): Promise<{ recorded: boolean }> {
  const grantMap = grantsToLevelMap(await callerGrants(deps, input.caller));
  const actualLevel = grantMap[input.resource] ?? 'no_access';
  if (isLevelSufficient(actualLevel, input.level)) {
    return { recorded: false };
  }
  if (deps.rateLimiter) {
    const key = makeRateLimitKey(
      RATE_LIMIT_KEYS.REPORT_ACCESS_DENIED,
      `${input.caller.userId}:${input.resource}`,
    );
    const { allowed } = await deps.rateLimiter.consume(key, { limit: 1, windowMs: MINUTE_MS });
    if (!allowed) {
      return { recorded: false };
    }
  }
  emitDenied(deps, input.caller, input.resource, 'access');
  return { recorded: true };
}
