import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bootE2e,
  closeE2e,
  newPlayer,
  readJson,
  secretFromTotpUri,
  totpCode,
  type E2e,
} from '../index.js';

const PASSWORD = 'password1234';
const THIRTY_SECONDS_MS = 30_000;

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(e2e);
});

function cookieFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

function post(path: string, cookie: string, body: unknown) {
  return e2e.app.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  });
}

async function signIn(email: string, cookie?: string) {
  return e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
}

async function enrolTwoFactor(prefix: string) {
  const account = await newPlayer(e2e.app, prefix);
  const enable = await account.client.post('/identity/2fa/enable', {
    password: PASSWORD,
    method: 'app',
  });
  expect(enable.status).toBe(200);
  const { totpUri, backupCodes } = await readJson(enable);
  const secret = secretFromTotpUri(totpUri);
  const confirm = await account.client.post('/identity/2fa/verify', { code: totpCode(secret) });
  expect(confirm.status).toBe(200);
  return {
    email: account.email,
    secret,
    backupCodes: backupCodes as string[],
    cookie: cookieFrom(confirm),
  };
}

async function challengeWithBackupCode(email: string, code: string) {
  const challenge = await signIn(email);
  expect((await readJson(challenge)).twoFactorRedirect).toBe(true);
  return post('/identity/2fa/verify', cookieFrom(challenge), {
    code,
    method: 'backup_code',
    trustDevice: false,
  });
}

describe('backup codes for two-factor sign-in', () => {
  it('accepts each backup code once and refuses a spent code on a new challenge', async () => {
    const { email, backupCodes } = await enrolTwoFactor('backup-single-use');
    const [first, second] = backupCodes;
    if (!first || !second) {
      throw new Error('Missing backup codes');
    }

    expect((await challengeWithBackupCode(email, first)).status).toBe(200);
    expect((await challengeWithBackupCode(email, first)).ok).toBe(false);
    expect((await challengeWithBackupCode(email, second)).status).toBe(200);
  });

  it('accepts a backup code without its dash and refuses the dashless form of a spent code', async () => {
    const { email, backupCodes } = await enrolTwoFactor('backup-dashless');
    const [spent, unused] = backupCodes;
    if (!spent || !unused) {
      throw new Error('Missing backup codes');
    }
    expect(spent).toContain('-');
    expect(unused).toContain('-');

    expect((await challengeWithBackupCode(email, spent)).status).toBe(200);
    expect((await challengeWithBackupCode(email, unused.replace('-', ''))).status).toBe(200);
    expect((await challengeWithBackupCode(email, spent.replace('-', ''))).ok).toBe(false);
  });

  it('does not trust the device after a backup-code sign-in', async () => {
    const { email, secret, backupCodes } = await enrolTwoFactor('backup-trust');
    const [code] = backupCodes;
    if (!code) {
      throw new Error('Missing backup code');
    }

    const backupChallenge = await signIn(email);
    const backupVerified = await post('/identity/2fa/verify', cookieFrom(backupChallenge), {
      code,
      method: 'backup_code',
      trustDevice: true,
    });
    expect(backupVerified.status).toBe(200);
    expect(
      (await readJson(await signIn(email, cookieFrom(backupVerified)))).twoFactorRedirect,
    ).toBe(true);

    const totpChallenge = await signIn(email);
    const totpVerified = await post('/identity/2fa/verify', cookieFrom(totpChallenge), {
      code: totpCode(secret, Date.now() + THIRTY_SECONDS_MS),
      method: 'totp',
      trustDevice: true,
    });
    expect(totpVerified.status).toBe(200);
    expect(
      (await readJson(await signIn(email, cookieFrom(totpVerified)))).twoFactorRedirect,
    ).toBeUndefined();
  });

  it('voids the old backup codes when they are regenerated and accepts the new set', async () => {
    const { email, secret, backupCodes, cookie } = await enrolTwoFactor('backup-regenerate');
    const [oldCode] = backupCodes;
    if (!oldCode) {
      throw new Error('Missing backup code');
    }

    const regenerated = await post('/identity/2fa/backup-codes/regenerate', cookie, {
      password: PASSWORD,
      code: totpCode(secret, Date.now() + THIRTY_SECONDS_MS),
    });
    expect(regenerated.status).toBe(200);
    const fresh = (await readJson(regenerated)).backupCodes as string[];
    const [newCode] = fresh;
    if (!newCode) {
      throw new Error('Missing regenerated backup code');
    }
    expect(fresh).not.toContain(oldCode);

    expect((await challengeWithBackupCode(email, oldCode)).ok).toBe(false);
    expect((await challengeWithBackupCode(email, newCode)).status).toBe(200);
  });

  it('turns two-factor sign-in off when a backup code disables it', async () => {
    const { email, backupCodes, cookie } = await enrolTwoFactor('backup-disable');
    const [code] = backupCodes;
    if (!code) {
      throw new Error('Missing backup code');
    }

    const disabled = await post('/identity/2fa/disable', cookie, {
      password: PASSWORD,
      method: 'backup_code',
      code,
    });
    expect(disabled.status).toBe(200);

    const signedIn = await signIn(email);
    expect(signedIn.status).toBe(200);
    expect((await readJson(signedIn)).twoFactorRedirect).toBeUndefined();
  });
});
