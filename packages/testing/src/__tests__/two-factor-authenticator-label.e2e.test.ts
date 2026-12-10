import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineIgamingConfig } from '@openora/core/contracts';
import { bootE2e, closeE2e, newPlayer, readJson, type E2e } from '../index.js';

const BRAND_NAME = 'Acme Casino';
const LIBRARY_DEFAULT_ISSUER = 'Better Auth';

let branded: E2e;
let unbranded: E2e;

beforeAll(async () => {
  branded = await bootE2e({
    igaming: defineIgamingConfig({
      branding: { name: BRAND_NAME },
      currencies: ['USD'],
      jurisdictions: ['MT'],
    }),
  });
  unbranded = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(branded);
  await closeE2e(unbranded);
});

async function enrollAuthenticatorApp(e2e: E2e) {
  const { client } = await newPlayer(e2e.app, 'totp-label');
  const res = await client.post('/identity/2fa/enable', {
    password: 'password1234',
    method: 'app',
  });
  expect(res.status).toBe(200);
  const { totpUri } = (await readJson(res)) as { totpUri: string };
  return { totpUri, issuer: new URL(totpUri).searchParams.get('issuer') };
}

describe('authenticator-app setup label', () => {
  it('labels the otpauth uri with the configured brand name', async () => {
    const { totpUri, issuer } = await enrollAuthenticatorApp(branded);

    expect(totpUri.startsWith('otpauth://totp/Acme%20Casino:')).toBe(true);
    expect(issuer).toBe(BRAND_NAME);
  });

  it('keeps the library default label when no brand is configured', async () => {
    const { totpUri, issuer } = await enrollAuthenticatorApp(unbranded);

    expect(totpUri.startsWith('otpauth://totp/Better%20Auth:')).toBe(true);
    expect(issuer).toBe(LIBRARY_DEFAULT_ISSUER);
  });
});
