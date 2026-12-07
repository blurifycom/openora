import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_BLOCK_READER } from '@openora/core/contracts';
import {
  Container,
  ModuleRegistryImpl,
  type CoreTokenCatalog,
  type ServiceView,
} from '@openora/core/server';
import { serviceViewFor } from '@openora/core/testing';
import chatRemote from '../plugin.js';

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
  it('refuses to boot in a service that reaches chat remotely', async () => {
    vi.stubEnv('CHAT_SERVICE_URL', '');
    await expect(register(serviceViewFor(['wallet']))).rejects.toThrow(
      /Service "platform" reaches chat remotely, but CHAT_SERVICE_URL is not set/,
    );
  });

  it('boots and binds nothing in a monolith', async () => {
    vi.stubEnv('CHAT_SERVICE_URL', '');
    expect((await register(serviceViewFor())).has(CHAT_BLOCK_READER)).toBe(false);
  });
});
