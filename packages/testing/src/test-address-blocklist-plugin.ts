import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { ADDRESS_BLOCKLIST } from '@openora/core/contracts';

const STORE = Symbol.for('openora.testing.address-blocklist');
type BlocklistStore = { blocked: Set<string>; openAsks: Map<string, number> };
const holder = globalThis as typeof globalThis & { [STORE]?: BlocklistStore };
const store = (holder[STORE] ??= { blocked: new Set(), openAsks: new Map() });

export const blockTestAddress = (address: string) => {
  store.openAsks.delete(address);
  store.blocked.add(address);
};

export const blockTestAddressAfterAsks = (address: string, openAsks: number) => {
  store.blocked.delete(address);
  store.openAsks.set(address, openAsks);
};

export const unblockTestAddress = (address: string) => {
  store.openAsks.delete(address);
  store.blocked.delete(address);
};

const isBlocked = (address: string) => {
  const remaining = store.openAsks.get(address);
  if (remaining === undefined) {
    return store.blocked.has(address);
  }
  if (remaining > 0) {
    store.openAsks.set(address, remaining - 1);
    return false;
  }
  blockTestAddress(address);
  return true;
};

export default {
  id: 'testing-address-blocklist',
  dependsOn: ['compliance'],
  register(ctx) {
    ctx.provide(ADDRESS_BLOCKLIST, () => ({
      isBlocked: async (address: string) => isBlocked(address),
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
