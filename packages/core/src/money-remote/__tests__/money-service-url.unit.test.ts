import { afterEach, describe, expect, it, vi } from 'vitest';
import { WALLET_READER } from '@openora/core/contracts';
import {
  Container,
  ModuleRegistryImpl,
  type CoreTokenCatalog,
  type ServiceView,
} from '@openora/core/server';
import moneyRemote from '../plugin.js';

const MONOLITH: ServiceView = { name: null, serves: () => true, loads: () => true };

const split = (served: readonly string[]): ServiceView => ({
  name: 'platform',
  serves: (id) => served.includes(id),
  loads: () => true,
});

async function register(service: ServiceView) {
  const container = new Container<CoreTokenCatalog>();
  const registry = new ModuleRegistryImpl<CoreTokenCatalog>(container, service);
  registry.setOwner(moneyRemote.id);
  await moneyRemote.register(registry);
  return container;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('money-remote without MONEY_SERVICE_URL', () => {
  it('refuses to boot in the service it is home to', async () => {
    vi.stubEnv('MONEY_SERVICE_URL', '');
    await expect(register(split(['money-remote']))).rejects.toThrow(
      /Service "platform" is home to money-remote, but MONEY_SERVICE_URL is not set/,
    );
  });

  it.each([
    ['a monolith', MONOLITH],
    ['a service that loads it without routes', split(['wallet'])],
  ])('boots and binds nothing in %s', async (_where, service) => {
    vi.stubEnv('MONEY_SERVICE_URL', '');
    expect((await register(service)).has(WALLET_READER)).toBe(false);
  });
});
