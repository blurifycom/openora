import { ORPCError } from '@orpc/server';
import type { GeoCheckCommands } from '@openora/core/contracts';

export async function assertCountryAllowed(
  geoCheck: GeoCheckCommands | undefined,
  account: { role: string },
  ip: string | null,
  onDenied?: (countryCode: string | null) => Promise<void> | void,
): Promise<void> {
  if (!geoCheck || account.role === 'admin') {
    return;
  }
  const decision = await geoCheck.checkAccess(ip);
  if (decision.allowed) {
    return;
  }
  await onDenied?.(decision.countryCode);
  throw new ORPCError('FORBIDDEN', {
    message: 'Login is unavailable',
    data: { code: 'GEO_BLOCKED' },
  });
}
