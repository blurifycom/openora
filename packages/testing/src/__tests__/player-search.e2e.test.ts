import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bootE2e,
  closeE2e,
  readJson,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;
let viewer: TestClient;
const stem = `s${randomUUID().replaceAll('-', '').slice(0, 8)}`;

async function register(username: string) {
  return registerAndMaterializePlayer(e2e.app, { email: `${username}@e2e.test`, username });
}

async function search(query: string): Promise<string[]> {
  const res = await viewer.get(`/players/search?${query}`);
  expect(res.status).toBe(200);
  return ((await readJson(res)) as { username: string }[]).map((p) => p.username);
}

beforeAll(async () => {
  e2e = await bootE2e();
  ({ client: viewer } = await register(`${stem}_b`));
  for (const suffix of ['d', 'a', 'c', 'e']) {
    await register(`${stem}_${suffix}`);
  }
  const { userId: blockedId } = await register(`${stem}_ab`);
  const block = await viewer.post('/chat/blocks', { blockedId });
  expect(block.status).toBe(200);
}, 180_000);

afterAll(async () => {
  await closeE2e(e2e);
});

describe('player search', () => {
  it('pages alphabetical matches without the viewer or a blocked player', async () => {
    expect(await search(`q=${stem}&limit=2`)).toEqual([`${stem}_a`, `${stem}_c`]);
    expect(await search(`q=${stem}&limit=2&page=2`)).toEqual([`${stem}_d`, `${stem}_e`]);
    expect(await search(`q=${stem}&limit=2&page=3`)).toEqual([]);
  });

  it('does not match on email', async () => {
    expect(await search(`q=${stem}_a%40e2e`)).toEqual([]);
  });

  it('refuses an anonymous caller', async () => {
    const res = await e2e.app.app.request(`/players/search?q=${stem}`);
    expect(res.status).toBe(401);
  });

  it('names no internal object when the friend request target does not exist', async () => {
    const res = await viewer.post('/social/friend-requests', { targetUserId: randomUUID() });
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).toContain('Player not found');
    expect(body).not.toContain('FriendRequestTarget');
  });
});
