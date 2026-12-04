import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, registerAndMaterializePlayer, type E2e } from '../index.js';
import { avatarPolicyState } from '../test-avatar-policy-plugin.js';
import { TEST_AVATAR_HOST } from '../test-avatar-config-plugin.js';

const configPlugin = {
  id: 'testing-avatar-config',
  path: fileURLToPath(new URL('../test-avatar-config-plugin.ts', import.meta.url)),
};
const policyPlugin = {
  id: 'testing-avatar-policy',
  path: fileURLToPath(new URL('../test-avatar-policy-plugin.ts', import.meta.url)),
};

const avatar = (name: string) => `https://${TEST_AVATAR_HOST}/${name}.png`;

const newPlayer = (e2e: E2e) =>
  registerAndMaterializePlayer(e2e.app, { email: `avatar-${randomUUID()}@e2e.test` });

const imageOf = async (client: { get(path: string): Promise<Response> }) =>
  ((await (await client.get('/identity/me')).json()) as { image: string | null }).image;

describe('an avatar change when no avatar policy is bound', () => {
  let e2e: E2e;

  beforeAll(async () => {
    e2e = await bootE2e({ plugins: [...(await loadExtensions()), configPlugin] });
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('saves an avatar on an allowed host', async () => {
    const { client } = await newPlayer(e2e);

    const res = await client.patch('/identity/profile', { image: avatar('free') });

    expect(res.status).toBe(200);
    expect(await imageOf(client)).toBe(avatar('free'));
  });

  it('still refuses an avatar on an unlisted host', async () => {
    const { client } = await newPlayer(e2e);

    const res = await client.patch('/identity/profile', { image: 'https://evil.test/a.png' });

    expect(res.status).toBe(400);
    expect(await imageOf(client)).toBeNull();
  });
});

describe('an avatar change when an avatar policy is bound', () => {
  let e2e: E2e;
  const state = avatarPolicyState;

  beforeAll(async () => {
    e2e = await bootE2e({
      plugins: [...(await loadExtensions()), configPlugin, policyPlugin],
    });
  });

  beforeEach(() => {
    state.reset();
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('refuses with the reason and leaves the avatar unchanged', async () => {
    const { client, userId } = await newPlayer(e2e);
    expect((await client.patch('/identity/profile', { image: avatar('kept') })).status).toBe(200);
    state.decide = async ({ image }) => (image === avatar('locked') ? 'rank_locked' : null);

    const res = await client.patch('/identity/profile', { image: avatar('locked'), name: 'Nope' });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ data: { reason: 'rank_locked' } });
    expect(await imageOf(client)).toBe(avatar('kept'));
    expect(state.calls.at(-1)).toEqual({ userId, image: avatar('locked') });
  });

  it('saves an avatar the policy allows', async () => {
    const { client } = await newPlayer(e2e);

    const res = await client.patch('/identity/profile', { image: avatar('open') });

    expect(res.status).toBe(200);
    expect(await imageOf(client)).toBe(avatar('open'));
    expect(state.calls).toHaveLength(1);
  });

  it('does not consult the policy when the avatar is cleared or not sent', async () => {
    const { client } = await newPlayer(e2e);

    expect((await client.patch('/identity/profile', { image: null })).status).toBe(200);
    expect((await client.patch('/identity/profile', { theme: 'dark' })).status).toBe(200);
    expect((await client.patch('/identity/profile', { language: 'en' })).status).toBe(200);

    expect(state.calls).toHaveLength(0);
  });

  it('answers 401 without consulting the policy when there is no session', async () => {
    const res = await e2e.app.app.request('/identity/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: avatar('anon') }),
    });

    expect(res.status).toBe(401);
    expect(state.calls).toHaveLength(0);
  });

  it('does not let the policy overrule the host allow-list', async () => {
    const { client } = await newPlayer(e2e);

    const res = await client.patch('/identity/profile', { image: 'https://evil.test/a.png' });

    expect(res.status).toBe(400);
    expect(state.calls).toHaveLength(0);
  });
});
