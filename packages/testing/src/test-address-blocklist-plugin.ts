import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { ADDRESS_BLOCKLIST } from '@openora/core/contracts';

const STORE = Symbol.for('openora.testing.address-blocklist');
const holder = globalThis as typeof globalThis & { [STORE]?: Set<string> };
const blockedAddresses = (holder[STORE] ??= new Set<string>());

export const blockTestAddress = (address: string) => {
  blockedAddresses.add(address);
};

export const unblockTestAddress = (address: string) => {
  blockedAddresses.delete(address);
};

export default {
  id: 'testing-address-blocklist',
  dependsOn: ['compliance'],
  register(ctx) {
    ctx.provide(ADDRESS_BLOCKLIST, () => ({
      isBlocked: async (address: string) => blockedAddresses.has(address),
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
