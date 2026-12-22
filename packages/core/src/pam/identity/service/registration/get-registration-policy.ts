import { type RegistrationPolicy, resolveMinPlayerAge } from '@openora/core/contracts';
import type { IdentityDeps } from '../shared/deps.js';

export function getRegistrationPolicy(deps: IdentityDeps): RegistrationPolicy {
  return { minPlayerAge: resolveMinPlayerAge(deps.platformConfig) };
}
