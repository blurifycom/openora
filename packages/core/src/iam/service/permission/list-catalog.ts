import {
  statement,
  type ResourceName,
  readActionsOf,
  SUPPORTED_LEVELS,
  actionsOf,
  type PermissionLevel,
} from '@openora/core/server';
import { InvalidGrantError } from './permission.errors.js';

const NON_ASSIGNABLE_MODULES: ReadonlySet<string> = new Set(['admin']);

function buildCatalog() {
  return {
    modules: (Object.keys(statement) as ResourceName[])
      .filter((resource) => !NON_ASSIGNABLE_MODULES.has(resource))
      .map((resource) => ({
        resource,
        actions: (statement[resource] as readonly string[]).slice(),
        readActions: readActionsOf(statement[resource] as readonly string[]),
      })),
    levels: SUPPORTED_LEVELS.slice(),
  };
}

export function validateGrants(grants: ReadonlyArray<{ resource: string; level: string }>): void {
  for (const g of grants) {
    const known = actionsOf(g.resource);
    if (!known || NON_ASSIGNABLE_MODULES.has(g.resource)) {
      throw new InvalidGrantError();
    }
    if (!SUPPORTED_LEVELS.includes(g.level as PermissionLevel)) {
      throw new InvalidGrantError();
    }
  }
}

export function listCatalog() {
  return buildCatalog();
}
