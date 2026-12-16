import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootE2e, closeE2e, registerAndMaterializePlayer, type E2e } from '../index.js';

describe('a profile update', () => {
  let e2e: E2e;

  beforeAll(async () => {
    e2e = await bootE2e();
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('saves the change without setting a cookie a late answer could replay over another sign-in', async () => {
    const { client } = await registerAndMaterializePlayer(e2e.app, {
      email: `profile-cookie-${randomUUID()}@e2e.test`,
    });

    const res = await client.patch('/identity/profile', { name: 'Ada' });

    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual([]);
    const me = await client.get('/identity/me');
    expect(me.status).toBe(200);
    expect(((await me.json()) as { name: string }).name).toBe('Ada');
  });
});
