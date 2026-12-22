import type { SportsbookAvailability } from '../../contract/index.js';
import { findRegion } from './find-region.js';
import type { SportsbookSessionDeps } from './session.types.js';

export async function getAvailability(
  deps: SportsbookSessionDeps,
  ipAddress: string | null,
): Promise<SportsbookAvailability> {
  const region = await findRegion(deps, ipAddress);
  return region.available
    ? { available: true, reason: null }
    : { available: false, reason: region.reason };
}
