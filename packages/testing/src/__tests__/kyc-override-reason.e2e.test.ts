import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e({ plugins: await loadExtensions() });
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

describe('a KYC override needs a reason', () => {
  it('refuses an override with an empty, blank or missing reason and leaves the status unchanged', async () => {
    const account = await registerAndMaterializePlayer(e2e.app, {
      email: `kyc-reason-${randomUUID()}@e2e.test`,
    });
    const url = `/compliance/players/${account.userId}/kyc/override`;

    for (const reason of ['', '   ']) {
      const res = await admin.post(url, {
        userId: account.userId,
        tier: 'basic',
        status: 'approved',
        reason,
      });
      expect(res.status).toBe(400);
    }
    const missing = await admin.post(url, {
      userId: account.userId,
      tier: 'basic',
      status: 'approved',
    });
    expect(missing.status).toBe(400);

    const me = await account.client.get('/compliance/kyc/me');
    expect(me.status).toBe(200);
    const body = (await me.json()) as {
      basic: { current: { status: string } | null; history: unknown[] };
    };
    expect(body.basic.current).toBeNull();
    expect(body.basic.history).toEqual([]);
  });
});
