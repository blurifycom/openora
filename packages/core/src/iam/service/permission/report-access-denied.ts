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

export function grantsToLevelMap(grants: readonly AdminGrant[]) {
  const byResource = new Map<string, Set<string>>();
  for (const g of grants) {
    let actions = byResource.get(g.resource);
    if (!actions) {
      actions = new Set();
      byResource.set(g.resource, actions);
    }
    actions.add(g.action);
  }
  const map: Record<string, PermissionLevel> = {};
  for (const [resource, actions] of byResource) {
    const all = actionsOf(resource);
    if (!all) {
      continue;
    }
    if (all.every((a) => actions.has(a))) {
      map[resource] = 'read_write';
    } else {
      const read = readActionsOf(all);
      map[resource] = read.length > 0 && read.every((a) => actions.has(a)) ? 'read' : 'no_access';
    }
  }
  return map;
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
