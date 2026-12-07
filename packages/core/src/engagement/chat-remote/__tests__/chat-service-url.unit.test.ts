import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_BLOCK_READER } from '@openora/core/contracts';
import {
  Container,
  ModuleRegistryImpl,
  type CoreTokenCatalog,
  type ServiceView,
} from '@openora/core/server';
import chatRemote from '../plugin.js';

const MONOLITH: ServiceView = { name: null, serves: () => true, loads: () => true };

const split = (served: readonly string[]): ServiceView => ({
  name: 'platform',
  serves: (id) => served.includes(id),
  loads: () => true,
});

async function register(service: ServiceView) {
  const container = new Container<CoreTokenCatalog>();
  const registry = new ModuleRegistryImpl<CoreTokenCatalog>(container, service);
  registry.setOwner(chatRemote.id);
  await chatRemote.register(registry);
  return container;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('chat-remote without CHAT_SERVICE_URL', () => {
  it('refuses to boot in the service it is home to', async () => {
    vi.stubEnv('CHAT_SERVICE_URL', '');
    await expect(register(split(['chat-remote']))).rejects.toThrow(
      /Service "platform" is home to chat-remote, but CHAT_SERVICE_URL is not set/,
    );
  });

  it.each([
    ['a monolith', MONOLITH],
    ['a service that loads it without routes', split(['wallet'])],
  ])('boots and binds nothing in %s', async (_where, service) => {
    vi.stubEnv('CHAT_SERVICE_URL', '');
    expect((await register(service)).has(CHAT_BLOCK_READER)).toBe(false);
  });
});
