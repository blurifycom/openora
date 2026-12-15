import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootE2e, closeE2e, newPlayer, readJson, type E2e } from '../index.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(e2e);
});

const CODES = ['1001', '1002', '1003', '1004', '1005', '1006'] as const;

describe('anti-phishing code changes', () => {
  it('accepts five changes in a window, refuses the sixth with a retry delay, and keeps the last accepted code', async () => {
    const { client } = await newPlayer(e2e.app, 'anti-phishing-limit');

    for (const code of CODES.slice(0, 5)) {
      const res = await client.post('/identity/security/anti-phishing-code', { code });
      expect(res.status, code).toBe(200);
      expect((await readJson(res)).antiPhishingCode).toBe(code);
    }

    const refused = await client.post('/identity/security/anti-phishing-code', { code: CODES[5] });
    expect(refused.status).toBe(429);
    const body = await readJson(refused);
    expect(body.data?.retryAfterMs).toEqual(expect.any(Number));
    expect(body.data.retryAfterMs).toBeGreaterThan(0);

    const reloaded = await readJson(await client.get('/identity/security/me'));
    expect(reloaded.antiPhishingCode).toBe(CODES[4]);
  });
});
