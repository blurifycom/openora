import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, newPlayer, type E2e, type TestClient } from '../index.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({ plugins: await loadExtensions() });
}, 60_000);

afterAll(() => closeE2e(e2e));

const CHANGE_LIMIT = 5;
const WINDOW_MS = 5 * 60 * 1000;

const setCode = (client: TestClient, code: string) =>
  client.post('/identity/security/anti-phishing-code', { code });

async function playerOutOfChanges() {
  const player = await newPlayer(e2e.app, 'anti-phishing');
  for (let change = 1; change <= CHANGE_LIMIT; change++) {
    const saved = await setCode(player.client, `code-${change}`);
    expect(saved.status, `change ${change}`).toBe(200);
  }
  return player;
}

describe('anti-phishing code change limit', () => {
  it('the sixth distinct change in the window is refused with the time left', async () => {
    const player = await playerOutOfChanges();

    const refused = await setCode(player.client, 'code-6');

    expect(refused.status).toBe(429);
    const body = (await refused.json()) as { code?: string; data?: { retryAfterMs?: number } };
    expect(body.code).toBe('TOO_MANY_REQUESTS');
    expect(body.data?.retryAfterMs).toBeGreaterThan(0);
    expect(body.data?.retryAfterMs).toBeLessThanOrEqual(WINDOW_MS);
  });

  it('the limit is per player and re-saving the current code is never blocked', async () => {
    const blocked = await playerOutOfChanges();
    const other = await newPlayer(e2e.app, 'anti-phishing-other');

    const sixth = await setCode(blocked.client, 'code-6');
    const otherSaved = await setCode(other.client, 'fresh-code');
    const resaved = await setCode(blocked.client, `code-${CHANGE_LIMIT}`);

    expect(sixth.status).toBe(429);
    expect(otherSaved.status).toBe(200);
    expect(resaved.status).toBe(200);
  });
});
