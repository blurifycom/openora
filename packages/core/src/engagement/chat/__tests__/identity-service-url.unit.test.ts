import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_READER } from '@openora/core/contracts';
import {
  Container,
  ModuleRegistryImpl,
  type CoreTokenCatalog,
  type ServiceView,
} from '@openora/core/server';
import chat from '../plugin.js';

const MONOLITH: ServiceView = { name: null, serves: () => true, loads: () => true };

const split = (served: readonly string[]): ServiceView => ({
  name: 'chat',
  serves: (id) => served.includes(id),
  loads: () => true,
});

async function register(service: ServiceView) {
  const container = new Container<CoreTokenCatalog>();
  const registry = new ModuleRegistryImpl<CoreTokenCatalog>(container, service);
  registry.setOwner(chat.id);
  await chat.register(registry);
  return container;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('chat with IDENTITY_SERVICE_URL', () => {
  it.each([
    ['a monolith', MONOLITH],
    ['a service identity is home to', split(['chat', 'identity'])],
  ])('refuses to boot in %s', async (_where, service) => {
    vi.stubEnv('IDENTITY_SERVICE_URL', 'http://identity.internal');
    await expect(register(service)).rejects.toThrow(/serves the identity module itself/);
  });

  it('reads accounts from identity in a service identity is not home to', async () => {
    vi.stubEnv('IDENTITY_SERVICE_URL', 'http://identity.internal');
    vi.stubEnv('INTERNAL_API_SECRETS', 'chat-identity-test-secret-0123456789abcdef');
    expect((await register(split(['chat']))).has(ACCOUNT_READER)).toBe(true);
  });
});
