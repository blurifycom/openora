import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asPlayer,
  bootE2e,
  closeE2e,
  newPlayer,
  newStaff,
  readJson,
  type E2e,
  type TestClient,
} from '../index.js';

const PASSWORD = 'password1234';
const COOKIE_DOMAIN = 'example.test';
const GAME_ID = '00000000-0000-4000-8000-000000000001';
const STREAM_READ_MS = 3000;

let e2e: E2e;

type Probe = { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; body?: unknown };

const playerFacingRoutes: Probe[] = [
  { method: 'GET', path: '/wallet/balance' },
  { method: 'GET', path: '/wallet/balances' },
  { method: 'GET', path: '/wallet/transactions' },
  { method: 'GET', path: '/wallet/turnover' },
  { method: 'GET', path: '/wallet/withdrawal-addresses' },
  { method: 'PUT', path: '/wallet/active-currency', body: { currency: 'USD' } },
  {
    method: 'POST',
    path: '/wallet/deposit',
    body: { amount: '1', currency: 'USD', idempotencyKey: GAME_ID },
  },
  {
    method: 'POST',
    path: '/wallet/withdraw',
    body: { amount: '1', currency: 'USD', idempotencyKey: GAME_ID },
  },
  { method: 'POST', path: '/wallet/deposits/address', body: { currency: 'USD' } },
  { method: 'GET', path: '/gaming/rounds' },
  { method: 'GET', path: '/gaming/favorites' },
  {
    method: 'POST',
    path: '/gaming/rounds/start',
    body: { gameId: GAME_ID, currency: 'USD', betAmount: '1' },
  },
  { method: 'POST', path: '/sportsbook/session', body: { currency: 'USD' } },
  { method: 'GET', path: '/sportsbook/bets' },
  { method: 'GET', path: '/promo/offers' },
  { method: 'GET', path: '/promo/balance' },
  { method: 'GET', path: '/promo/grants' },
  { method: 'GET', path: '/promo/rakeback' },
  { method: 'POST', path: '/promo/streaks/claim', body: { milestoneGrantId: GAME_ID } },
  { method: 'GET', path: '/compliance/limits' },
  { method: 'GET', path: '/compliance/rg/me' },
  {
    method: 'PUT',
    path: '/compliance/limits',
    body: { type: 'deposit', amount: '1', minutes: null, currency: 'USD', period: 'daily' },
  },
  { method: 'POST', path: '/compliance/rg/cooling-off', body: { durationHours: 24 } },
  {
    method: 'POST',
    path: '/compliance/rg/self-exclusion',
    body: { isPermanent: true, confirm: true },
  },
  { method: 'GET', path: '/profile' },
  { method: 'PATCH', path: '/profile', body: { hideUsernameOnLeaderboards: true } },
  { method: 'PUT', path: '/profile/display-currency', body: { currency: 'USD' } },
  { method: 'GET', path: '/social/friends' },
  { method: 'POST', path: '/social/friend-requests', body: { targetUserId: GAME_ID } },
  { method: 'GET', path: '/notifications' },
  { method: 'POST', path: '/notifications/read-all', body: {} },
  { method: 'POST', path: '/support-chat/session', body: {} },
  { method: 'GET', path: '/audit/me/rg-history' },
  {
    method: 'POST',
    path: '/identity/security/withdrawal-pin',
    body: { pin: '1234', confirmPin: '1234', currentPassword: PASSWORD },
  },
];

const send = (client: TestClient, probe: Probe) =>
  client.request(probe.path, {
    method: probe.method,
    ...(probe.body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(probe.body) }),
  });

async function firstEvents(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    return '';
  }
  const decoder = new TextDecoder();
  const deadline = Date.now() + STREAM_READ_MS;
  let text = '';
  while (Date.now() < deadline && !text.includes('event: error')) {
    const next = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), STREAM_READ_MS),
      ),
    ]);
    if (next.done) {
      break;
    }
    text += decoder.decode(next.value);
  }
  await reader.cancel().catch(() => undefined);
  return text;
}

describe('staff session against every player route family', () => {
  beforeAll(async () => {
    e2e = await bootE2e();
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('refuses a staff session on each player route and never refuses a player as staff', async () => {
    const staff = await newStaff(e2e.app, 'hostile-staff', 'super-admin');
    const player = await newPlayer(e2e.app, 'hostile-player');
    const staffClient = await asPlayer(e2e.app.app, { email: staff.email, password: PASSWORD });
    const playerClient = await asPlayer(e2e.app.app, { email: player.email, password: PASSWORD });

    for (const probe of playerFacingRoutes) {
      const label = `${probe.method} ${probe.path}`;
      const refused = await send(staffClient, probe);
      expect(refused.status, label).toBe(401);
      expect((await readJson(refused)).data?.reason, label).toBe('staff_session_not_allowed');

      const served = await send(playerClient, probe);
      const body = await readJson(served).catch(() => undefined);
      expect(body?.data?.reason, label).not.toBe('staff_session_not_allowed');
    }
  });

  it('opens no bonus balance stream for staff', async () => {
    const staff = await newStaff(e2e.app, 'hostile-stream', 'super-admin');
    const client = await asPlayer(e2e.app.app, { email: staff.email, password: PASSWORD });

    const streamed = await firstEvents(await client.get('/promo/balance/stream'));

    expect(streamed).toContain('event: error');
    expect(streamed).toContain('staff_session_not_allowed');
  });

  it('does not mount the better-auth handler', async () => {
    const staff = await newStaff(e2e.app, 'hostile-authapi', 'super-admin');
    const client = await asPlayer(e2e.app.app, { email: staff.email, password: PASSWORD });

    for (const path of ['/api/auth/get-session', '/api/auth/session', '/api/auth/list-sessions']) {
      expect([404, 405], path).toContain((await client.get(path)).status);
    }
  });

  it('ignores a client-supplied staff marker', async () => {
    const staff = await newStaff(e2e.app, 'hostile-spoof', 'super-admin');
    const client = await asPlayer(e2e.app.app, { email: staff.email, password: PASSWORD });

    for (const headers of [
      { 'x-staff': 'false' },
      { 'x-auth-staff': 'false' },
      { staff: 'false' },
    ]) {
      const res = await client.request('/wallet/balance?staff=false', { headers });
      expect(res.status).toBe(401);
      expect((await readJson(res)).data?.reason).toBe('staff_session_not_allowed');
    }

    const internal = await e2e.app.app.request('/internal/v1/identity/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cookie: '', authorization: '', staff: false }),
    });
    expect(internal.status).toBeGreaterThanOrEqual(400);
  });
});

describe('staff cookies on a shared cookie domain', () => {
  let previous: string | undefined;

  beforeAll(async () => {
    previous = process.env['AUTH_COOKIE_DOMAIN'];
    process.env['AUTH_COOKIE_DOMAIN'] = COOKIE_DOMAIN;
    e2e = await bootE2e();
  });

  afterAll(async () => {
    await closeE2e(e2e);
    if (previous === undefined) {
      delete process.env['AUTH_COOKIE_DOMAIN'];
    } else {
      process.env['AUTH_COOKIE_DOMAIN'] = previous;
    }
  });

  const login = (email: string) =>
    e2e.app.app.request('/identity/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });

  const sessionPair = (res: Response) =>
    (
      res.headers
        .getSetCookie()
        .find((c) => c.startsWith('better-auth.session_token=') && !/max-age=0/i.test(c)) ?? ''
    ).split(';')[0] ?? '';

  it('ends a staff session on sign-out', async () => {
    const staff = await newStaff(e2e.app, 'hostile-signout', 'admin');
    const cookie = sessionPair(await login(staff.email));
    const before = await e2e.app.app.request('/identity/me?audience=staff', {
      headers: { cookie },
    });
    expect((await readJson(before))?.id).toBe(staff.userId);

    const res = await e2e.app.app.request('/identity/logout', {
      method: 'POST',
      headers: { cookie },
    });

    expect(res.status).toBe(200);
    const after = await e2e.app.app.request('/identity/me?audience=staff', { headers: { cookie } });
    expect(await readJson(after)).toBeNull();
  });

  it('refuses a player route when the staff cookie leads a player cookie', async () => {
    const staff = await newStaff(e2e.app, 'hostile-mixed-staff', 'super-admin');
    const player = await newPlayer(e2e.app, 'hostile-mixed-player');
    const staffCookie = sessionPair(await login(staff.email));
    const playerCookie = sessionPair(await login(player.email));

    const res = await e2e.app.app.request('/wallet/balance', {
      headers: { cookie: `${staffCookie}; ${playerCookie}` },
    });

    expect(res.status).toBe(401);
    expect((await readJson(res)).data?.reason).toBe('staff_session_not_allowed');
  });
});
