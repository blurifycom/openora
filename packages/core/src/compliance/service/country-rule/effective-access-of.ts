import { type CountryRuleSettings, deniesAccess, mirrorTargetOf } from './denies-access.js';

export function effectiveAccessOf(rule: CountryRuleSettings, isDeploymentBlocked: boolean) {
  if (isDeploymentBlocked || deniesAccess(rule)) {
    return 'blocked' as const;
  }
  return mirrorTargetOf(rule) === null ? ('open' as const) : ('redirected' as const);
}
