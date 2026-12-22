import type { ClientMeta } from '@openora/core/contracts';
import type { WalletDeps } from './deps.js';
import { AddressBlockedError } from './shared.errors.js';

export async function assertAddressNotBlocked(
  deps: WalletDeps,
  ip: ClientMeta['ip'],
): Promise<void> {
  if (ip && (await deps.addressBlocklist?.isBlocked(ip))) {
    throw new AddressBlockedError();
  }
}
