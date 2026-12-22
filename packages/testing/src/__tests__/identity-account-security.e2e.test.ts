import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  newPlayer,
  newStaff,
  readJson,
  registerAndMaterializePlayer,
  secretFromTotpUri,
  totpCode,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';
import { sentSmsCodes } from './support/test-sms-plugin.js';

const PASSWORD = 'password1234';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-sms',
        path: fileURLToPath(new URL('./support/test-sms-plugin.ts', import.meta.url)),
      },
    ],
  });
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const send = (method: string, path: string, body: unknown, cookie = '') =>
  e2e.app.app.request(path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  });

const post = (path: string, body: unknown, cookie = '') => send('POST', path, body, cookie);

const cookieFrom = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

const expectStatus = async (res: Response, status: number) => {
  expect(res.status, await res.clone().text()).toBe(status);
};

const signIn = (body: Record<string, unknown>) =>
  post('/identity/login', { password: PASSWORD, ...body });

describe('sign-in and lockout', () => {
  it('registers, signs in by email and username, locks after five failures without leaking', async () => {
    const email = `id-lock-${randomUUID()}@e2e.test`;
    const username = uniqueUsername('lock');
    await registerAndMaterializePlayer(e2e.app, { email, username });
    await expectStatus(await signIn({ email }), 200);
    await expectStatus(await signIn({ username }), 200);
    await expectStatus(await signIn({ username: username.toUpperCase() }), 200);

    const nobody = `nobody-${randomUUID()}@e2e.test`;
    const failFiveTimes = async (address: string) => {
      const answers = [];
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        const res = await signIn({ email: address, password: 'wrong-pass-1' });
        const { status, message, data } = await readJson(res);
        answers.push({ status, message, code: data?.code, left: data?.attemptsRemaining });
      }
      return answers;
    };
    const known = await failFiveTimes(email);
    const unknown = await failFiveTimes(nobody);
    expect(known).toEqual(unknown);
    expect(known[4]?.code).toBe('ACCOUNT_LOCKED');
    expect((await signIn({ email })).status).toBe(401);
    expect((await signIn({ username })).status).toBe(401);
  });
});

describe('two-factor', () => {
  it('enables, signs in with a code and a backup code once, then disables', async () => {
    const account = await newPlayer(e2e.app, 'id-2fa');
    const enable = await account.client.post('/identity/2fa/enable', {
      password: PASSWORD,
      method: 'app',
    });
    await expectStatus(enable, 200);
    const { totpUri, backupCodes } = await readJson(enable);
    const secret = secretFromTotpUri(totpUri);
    await expectStatus(
      await account.client.post('/identity/2fa/verify', { code: totpCode(secret) }),
      200,
    );

    const challenge = async () => {
      const res = await signIn({ email: account.email });
      await expectStatus(res, 200);
      expect(await readJson(res.clone())).toMatchObject({ twoFactorRedirect: true });
      return cookieFrom(res);
    };
    const byCode = await post(
      '/identity/2fa/verify',
      { code: totpCode(secret, Date.now() + 30_000) },
      await challenge(),
    );
    await expectStatus(byCode, 200);

    const backupCode = (backupCodes as string[])[0];
    const useBackup = async () =>
      post('/identity/2fa/verify', { code: backupCode, method: 'backup_code' }, await challenge());
    const first = await useBackup();
    expect(first.status).toBe(200);
    const replay = await useBackup();
    expect(replay.status).toBeGreaterThanOrEqual(400);

    const cookie = cookieFrom(byCode);
    const wrongPassword = await post(
      '/identity/2fa/disable',
      { password: 'wrong-pass-1', code: totpCode(secret) },
      cookie,
    );
    expect(wrongPassword.status).toBeGreaterThanOrEqual(400);
    await expectStatus(
      await post('/identity/2fa/disable', { password: PASSWORD, code: totpCode(secret) }, cookie),
      200,
    );
    const after = await signIn({ email: account.email });
    await expectStatus(after, 200);
    expect((await readJson(after)).twoFactorRedirect).toBeFalsy();
  });
});

describe('phone login', () => {
  it('signs in with a verified phone and refuses a wrong or reused code', async () => {
    const account = await newPlayer(e2e.app, 'id-phone');
    const phone = `+48${randomInt(500_000_000, 599_999_999)}`;
    await expectStatus(
      await account.client.post('/identity/phone-verification/request', {
        phone,
        currentPassword: PASSWORD,
      }),
      200,
    );
    await expectStatus(
      await account.client.post('/identity/phone-verification/confirm', {
        phone,
        code: sentSmsCodes(phone).at(-1),
      }),
      200,
    );
    await expectStatus(await post('/identity/phone-login/request', { phone }), 200);
    const code = sentSmsCodes(phone).at(-1) ?? '';
    expect(sentSmsCodes(phone)).toHaveLength(2);
    const wrong = await post('/identity/phone-login/verify', {
      phone,
      code: code === '000000' ? '111111' : '000000',
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    const ok = await post('/identity/phone-login/verify', { phone, code });
    await expectStatus(ok, 200);
    await expectStatus(
      await e2e.app.app.request('/identity/me', { headers: { cookie: cookieFrom(ok) } }),
      200,
    );
    const reused = await post('/identity/phone-login/verify', { phone, code });
    expect(reused.status).toBeGreaterThanOrEqual(400);
  });
});

describe('sessions', () => {
  const login = (email: string) => asPlayer(e2e.app.app, { email, password: PASSWORD });

  it('ends the other sessions on password change', async () => {
    const account = await newPlayer(e2e.app, 'id-pw');
    const other = await login(account.email);
    await expectStatus(await other.get('/identity/me'), 200);
    await expectStatus(
      await account.client.post('/identity/password/change', {
        currentPassword: PASSWORD,
        newPassword: 'N3w-password-9876',
      }),
      200,
    );
    expect((await other.get('/profile')).status).toBe(401);
    expect(await (await other.get('/identity/me')).json()).toBeNull();
    expect((await signIn({ email: account.email })).status).toBeGreaterThanOrEqual(400);
    await expectStatus(await signIn({ email: account.email, password: 'N3w-password-9876' }), 200);
  });

  it('lets an admin list and end sessions, and refuses support staff and players', async () => {
    const account = await newPlayer(e2e.app, 'id-sess');
    const second = await login(account.email);
    const list = (client: TestClient) => client.get(`/identity/sessions?userId=${account.userId}`);
    const support = await newStaff(e2e.app, 'id-support', 'customer-support-agent');
    const supportClient = await login(support.email);

    const listed = await list(admin);
    await expectStatus(listed, 200);
    const { items, total } = await readJson(listed);
    expect(total).toBe(3);
    const id = (items as { id: string }[])[0]?.id;
    await expectStatus(await second.get('/profile'), 200);

    for (const [client, label] of [
      [supportClient, 'support'],
      [second, 'player'],
    ] as const) {
      for (const res of [
        await list(client),
        await client.post('/identity/sessions/revoke', { userId: account.userId, id }),
        await client.post('/identity/sessions/revoke-all', { userId: account.userId }),
        await client.get('/identity/sessions/all'),
      ]) {
        expect(res.status, label).toBe(403);
      }
    }
    const anonymous = await e2e.app.app.request(`/identity/sessions?userId=${account.userId}`);
    expect(anonymous.status).toBe(401);

    await expectStatus(
      await admin.post('/identity/sessions/revoke', { userId: account.userId, id }),
      200,
    );
    expect((await second.get('/profile')).status).toBe(401);
    await expectStatus(await account.client.get('/profile'), 200);
    await expectStatus(
      await admin.post('/identity/sessions/revoke-all', { userId: account.userId }),
      200,
    );
    expect((await account.client.get('/profile')).status).toBe(401);
  });
});

describe('withdrawal PIN', () => {
  it('is set, refuses a wrong password or format, and is removed', async () => {
    const email = `id-pin-${randomUUID()}@e2e.test`;
    await registerAndMaterializePlayer(e2e.app, { email });
    const cookie = cookieFrom(await signIn({ email }));
    const set = (body: Record<string, unknown>) =>
      post(
        '/identity/security/withdrawal-pin',
        { pin: '4821', confirmPin: '4821', currentPassword: PASSWORD, ...body },
        cookie,
      );
    const remove = (currentPassword: string) =>
      send('DELETE', '/identity/security/withdrawal-pin', { currentPassword }, cookie);

    expect((await set({ currentPassword: 'wrong-pass-1' })).status).toBeGreaterThanOrEqual(400);
    await expectStatus(await set({ confirmPin: '4822' }), 400);
    await expectStatus(await set({ pin: '12345', confirmPin: '12345' }), 400);
    const ok = await set({});
    await expectStatus(ok, 200);
    expect((await remove('wrong-pass-1')).status).toBeGreaterThanOrEqual(400);
    const removed = await remove(PASSWORD);
    await expectStatus(removed, 200);
  });
});

describe('admin search with wildcards', () => {
  const total = async (path: string, key: string, term: string) => {
    const res = await admin.get(`${path}?${key}=${encodeURIComponent(term)}`);
    await expectStatus(res, 200);
    return (await readJson(res)).total;
  };

  it('matches % and _ literally in the session search', async () => {
    const tag = `w${randomUUID().slice(0, 8)}`;
    await newPlayer(e2e.app, `${tag}a_b`);
    await newPlayer(e2e.app, `${tag}axb`);
    const find = (term: string) => total('/identity/sessions/all', 'query', term);
    const all = await find(tag);
    expect(await find(`${tag}a_b`)).toBe(all / 2);
    expect(await find(`${tag}%b`)).toBe(0);
  });
});
