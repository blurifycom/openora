import { enabledSocialProviders } from '@openora/core/server';
import type { IdentityDeps } from '../shared/deps.js';

export function listSocialProviders(deps: IdentityDeps) {
  return { providers: enabledSocialProviders(deps.social) };
}
