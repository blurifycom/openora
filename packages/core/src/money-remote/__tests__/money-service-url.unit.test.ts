import { afterEach, describe, expect, it, vi } from 'vitest';
import { WALLET_READER } from '@openora/core/contracts';
import {
  Container,
  ModuleRegistryImpl,
  type CoreTokenCatalog,
  type ServiceView,
} from '@openora/core/server';
import { serviceViewFor } from '@openora/core/testing';
import moneyRemote from '../plugin.js';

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
  it('refuses to boot in a service that reaches money remotely', async () => {
    vi.stubEnv('MONEY_SERVICE_URL', '');
    await expect(register(serviceViewFor(['wallet']))).rejects.toThrow(
      /Service "platform" reaches money remotely, but MONEY_SERVICE_URL is not set/,
    );
  });

  it('boots and binds nothing in a monolith', async () => {
    vi.stubEnv('MONEY_SERVICE_URL', '');
    expect((await register(serviceViewFor())).has(WALLET_READER)).toBe(false);
  });
});
