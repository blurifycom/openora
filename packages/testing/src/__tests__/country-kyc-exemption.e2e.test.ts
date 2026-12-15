import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { asAdmin, bootE2e, closeE2e, readJson, type E2e, type TestClient } from '../index.js';
import { asPlayer } from '../request.js';
import { uniqueUsername, verifyEmailByOtp } from '../register.js';

const RULES = '/compliance/country-rules';
const KYC_ME = '/compliance/kyc/me';
const EXEMPT_COUNTRY = 'PL';
const EXEMPT_IP = '203.0.113.20';
const UNMAPPED_IP = '198.18.77.1';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-geo-ip',
        path: fileURLToPath(new URL('../test-geo-ip-plugin.ts', import.meta.url)),
      },
    ],
  });
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

async function storedRule(): Promise<{ kycRequired: boolean; updatedAt: string | null } | null> {
  const rows = (await readJson(await admin.get(RULES))) as {
    countryCode: string;
    kycRequired: boolean;
    updatedAt: string | null;
  }[];
  return rows.find((row) => row.countryCode === EXEMPT_COUNTRY) ?? null;
}

async function setKycRule(kycRequired: boolean) {
  const before = await storedRule();
  const res = await admin.put(RULES, {
    countryCode: EXEMPT_COUNTRY,
    blacklisted: false,
    redirectIp: false,
    kycRequired,
    mirrorUrl: null,
    expectedUpdatedAt: before?.updatedAt ?? null,
    confirm: true,
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function registerFrom(ipAddress: string): Promise<TestClient> {
  const email = `kyc-exempt-${randomUUID()}@e2e.test`;
  const res = await e2e.app.app.request('/identity/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ipAddress },
    body: JSON.stringify({
      email,
      password: 'password1234',
      username: uniqueUsername('kycexempt'),
      acceptedTerms: true,
      acceptedAge: true,
    }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  await verifyEmailByOtp(e2e.app, email);
  const client = await asPlayer(e2e.app.app, { email });
  expect((await client.get('/profile')).status).toBe(200);
  return client;
}

async function basicKyc(client: TestClient) {
  const res = await client.get(KYC_ME);
  expect(res.status).toBe(200);
  const body = (await readJson(res)) as {
    basic: { current: { status: string; exempt: boolean; documentTypes: string[] } | null };
  };
  return body.basic.current;
}

describe('a country with KYC turned off approves KYC at registration', () => {
  it('approves an exempt registration, leaves other registrations unverified, and keeps the approval when the rule flips back', async () => {
    await setKycRule(false);

    const elsewhere = await registerFrom(UNMAPPED_IP);
    const exempt = await registerFrom(EXEMPT_IP);
    await expect
      .poll(async () => (await basicKyc(exempt))?.status, { timeout: 15_000 })
      .toBe('approved');
    expect(await basicKyc(exempt)).toMatchObject({ exempt: true, documentTypes: [] });
    expect(await basicKyc(elsewhere)).toBeNull();

    await setKycRule(true);
    expect((await basicKyc(exempt))?.status).toBe('approved');
  });
});
