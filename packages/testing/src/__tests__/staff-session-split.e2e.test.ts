import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, gt } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { session, user } from '@openora/core/pam/schema/identity';
import { tag, tagRule } from '@openora/core/pam/schema/tag';
import { tagKeys } from '@openora/core/contracts';
import {
  asPlayer,
  assignIamRoleByKey,
  bootE2e,
  closeE2e,
  flushAudit,
  newPlayer,
  newStaff,
  readJson,
  secretFromTotpUri,
  totpCode,
  type E2e,
  type TestClient,
} from '../index.js';

const PASSWORD = 'password1234';
const COOKIE_DOMAIN = 'example.test';
const SESSION_COOKIES = ['session_token', 'session_data', 'dont_remember'] as const;
const AUDIT_POLL_TIMEOUT_MS = 10_000;

let e2e: E2e;

const db = () => e2e.app.container.get(DRIZZLE).db;

async function expectStaffRefused(res: Response, label: string) {
  expect(res.status, label).toBe(401);
  expect((await readJson(res)).data?.reason, label).toBe('staff_session_not_allowed');
}

async function signIn(email: string): Promise<TestClient> {
  return asPlayer(e2e.app.app, { email, password: PASSWORD });
}

const me = (client: TestClient, audience?: string) =>
  client.get(audience ? `/identity/me?audience=${audience}` : '/identity/me');

async function auditActors(resourceType: string, resourceId: string, expected = 1) {
  const deadline = Date.now() + AUDIT_POLL_TIMEOUT_MS;
  for (;;) {
    await flushAudit(e2e.app);
    const rows = await db()
      .select({ actorId: auditLog.actorId, action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.resourceType, resourceType), eq(auditLog.resourceId, resourceId)));
    if (rows.length >= expected || Date.now() > deadline) {
      return rows;
    }
    await delay(100);
  }
}

describe('staff sessions on a casino host', () => {
  beforeAll(async () => {
    e2e = await bootE2e();
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('refuses a staff session on wallet and bonus reads', async () => {
    const staff = await newStaff(e2e.app, 'split-staff', 'customer-support-agent');
    const client = await signIn(staff.email);

    for (const path of ['/wallet/balance', '/promo/offers']) {
      await expectStaffRefused(await client.get(path), path);
    }
  });

  it('serves a player on the same routes, and an RG self-protection route while two-factor setup is pending', async () => {
    const player = await newPlayer(e2e.app, 'split-player');
    const client = await signIn(player.email);

    for (const path of ['/wallet/balance', '/promo/offers']) {
      expect((await client.get(path)).status, path).toBe(200);
    }

    await db()
      .update(user)
      .set({ requireTwoFactorOnLogin: true, twoFactorEnabled: false })
      .where(eq(user.id, player.userId));
    expect((await client.get('/compliance/rg/me')).status).toBe(200);
    expect((await readJson(await client.get('/wallet/balance'))).data?.reason).toBe(
      'two_factor_setup_required',
    );
  });

  it('serves a granted staff session on admin routes and records the staff member as the actor', async () => {
    const staff = await newStaff(e2e.app, 'split-super', 'super-admin');
    const player = await newPlayer(e2e.app, 'split-tagged');
    const client = await signIn(staff.email);

    const exported = await client.get('/audit/export');
    expect(exported.status).toBe(200);
    await flushAudit(e2e.app);
    const exports = await db()
      .select({ actorId: auditLog.actorId })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'audit.export'), eq(auditLog.actorId, staff.userId)));
    expect(exports).toHaveLength(1);

    const ruled = new Set(
      (
        await db().select({ key: tag.key }).from(tag).innerJoin(tagRule, eq(tagRule.tagId, tag.id))
      ).map((row) => row.key),
    );
    const key = tagKeys.find((candidate) => candidate !== 'vip' && !ruled.has(candidate));
    if (!key) {
      throw new Error('every tag key has a rule');
    }
    await db().delete(tag).where(eq(tag.key, key));
    expect((await client.post('/tag', { key, isSticky: false })).status).toBe(200);
    expect((await client.del(`/tag/${key}`)).status).toBe(200);
    const tagActors = await auditActors('tag', key, 2);
    expect(tagActors.map((row) => row.actorId)).toEqual([staff.userId, staff.userId]);

    const assigned = await client.post(`/player/${player.playerId}/player-tag`, {
      tagKey: 'vip',
      assignReason: 'staff split e2e',
      assignActor: 'manual',
    });
    expect(assigned.status).toBe(200);
    expect((await readJson(assigned)).assignActorUserId).toBe(staff.userId);
    const removed = await client.request(`/player/${player.playerId}/player-tag/vip`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ removalReason: 'staff split e2e', removalActor: 'manual' }),
    });
    expect(removed.status).toBe(200);
    expect((await readJson(removed)).removalActorUserId).toBe(staff.userId);

    const token = await client.post('/iam/my-mcp-tokens', {
      label: 'split',
      currentPassword: PASSWORD,
    });
    expect(token.status).toBe(409);
    expect((await readJson(token)).data?.reason).not.toBe('staff_session_not_allowed');

    for (const path of [`/identity/sessions?userId=${staff.userId}`, '/identity/sessions/all']) {
      const res = await client.get(path);
      expect(res.status, path).toBe(200);
      const body = await readJson(res);
      expect(
        body.items.some((item: { current?: boolean }) => item.current),
        path,
      ).toBe(true);
    }
  });

  it('serves a staff session on the routes staff share with players', async () => {
    const staff = await newStaff(e2e.app, 'split-shared', 'admin');
    const client = await signIn(staff.email);

    const sessions = await client.get('/identity/sessions/me');
    expect(sessions.status).toBe(200);
    expect((await client.get('/identity/admin-security/status')).status).toBe(200);
    expect((await client.post('/chat/global', { content: 'staff hello' })).status).toBe(200);
    expect(
      (await client.get('/chat-command/mention-search?q=sp&roomId=__global&limit=5')).status,
    ).toBe(200);
    expect((await client.get('/exchange-rate/rates?to=USD&from[]=EUR')).status).toBe(200);
    const player = await newPlayer(e2e.app, 'split-shared-card');
    expect((await client.get(`/players/${player.userId}/profile-card`)).status).toBe(200);
    await expectStaffRefused(await client.get('/players/search?q=split'), 'player search');

    const other = await signIn(staff.email);
    const otherSession = (await readJson(await other.get('/identity/sessions/me'))).items.find(
      (item: { current?: boolean }) => item.current,
    );
    expect(
      (await client.post('/identity/sessions/me/revoke', { id: otherSession.id })).status,
    ).toBe(200);

    const changed = await client.post('/identity/password/change', {
      currentPassword: PASSWORD,
      newPassword: 'password5678',
    });
    expect(changed.status).toBe(200);
  });

  it('serves a staff session pending two-factor setup on its own sessions', async () => {
    const staff = await newStaff(e2e.app, 'split-pending', 'admin');
    await db()
      .update(user)
      .set({ requireTwoFactorOnLogin: true, twoFactorEnabled: false })
      .where(eq(user.id, staff.userId));
    const client = await signIn(staff.email);

    expect((await client.get('/identity/sessions/me')).status).toBe(200);
  });

  it('answers me for staff only when the backoffice asks for the staff audience', async () => {
    const staff = await newStaff(e2e.app, 'split-me-staff', 'admin');
    const client = await signIn(staff.email);

    expect(await readJson(await me(client))).toBeNull();
    expect(await readJson(await me(client, 'player'))).toBeNull();
    expect((await readJson(await me(client, 'staff')))?.id).toBe(staff.userId);
  });

  it('answers me for a player only on the player audience', async () => {
    const player = await newPlayer(e2e.app, 'split-me-player');
    const client = await signIn(player.email);

    expect((await readJson(await me(client)))?.id).toBe(player.userId);
    expect((await readJson(await me(client, 'player')))?.id).toBe(player.userId);
    expect(await readJson(await me(client, 'staff'))).toBeNull();
  });

  it('refuses a player sign-in on the staff audience and keeps the player session unset', async () => {
    const player = await newPlayer(e2e.app, 'split-audience-player');

    const refused = await e2e.app.app.request('/identity/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: player.email, password: PASSWORD, audience: 'staff' }),
    });
    expect(refused.status).toBe(403);
    expect(refused.headers.get('set-cookie')).toBeNull();
    expect((await readJson(refused)).data?.code).toBe('AUDIENCE_MISMATCH');

    expect(await readJson(await me(await signIn(player.email), 'staff'))).toBeNull();
  });

  it('answers me with null without a session and refuses an unknown audience', async () => {
    expect(await readJson(await e2e.app.app.request('/identity/me'))).toBeNull();
    expect((await e2e.app.app.request('/identity/me?audience=bogus')).status).toBe(400);
  });

  it('refuses a player promoted to staff mid-session on player routes', async () => {
    const player = await newPlayer(e2e.app, 'split-promoted');
    const client = await signIn(player.email);
    expect((await client.get('/wallet/balance')).status).toBe(200);

    await assignIamRoleByKey(e2e.app.container, player.userId, 'admin');

    await expectStaffRefused(await client.get('/wallet/balance'), 'promoted');
  });

  it('serves a staff member demoted to player on player routes and refuses admin routes', async () => {
    const staff = await newStaff(e2e.app, 'split-demoted', 'admin');
    const client = await signIn(staff.email);
    await expectStaffRefused(await client.get('/wallet/balance'), 'before demotion');

    await db().update(user).set({ role: 'player' }).where(eq(user.id, staff.userId));

    expect((await client.get('/wallet/balance')).status).toBe(200);
    expect((await client.get('/audit/logs')).status).toBe(403);
  });

  it('refuses a two-factor staff account on the player audience before any code is asked, then signs it in on the staff audience', async () => {
    const staff = await newStaff(e2e.app, 'split-audience-staff', 'admin');
    const secret = await enrollTwoFactor(staff.email);
    const sessionsBefore = await sessionCount(staff.userId);

    const refused = await loginWithAudience(staff.email, 'player');
    expect(refused.status).toBe(403);
    const refusedBody = await readJson(refused);
    expect(refusedBody.data?.code).toBe('AUDIENCE_MISMATCH');
    expect(refusedBody.twoFactorRedirect).toBeUndefined();
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect(await sessionCount(staff.userId)).toBe(sessionsBefore);

    const accepted = await loginWithAudience(staff.email, 'staff');
    expect(accepted.status).toBe(200);
    expect((await readJson(accepted)).twoFactorRedirect).toBe(true);
    const [challenge] = setCookiesNamed(accepted, 'two_factor');
    const verified = await e2e.app.app.request('/identity/2fa/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: pair(challenge ?? '') },
      body: JSON.stringify({ code: totpCode(secret, Date.now() + 30_000) }),
    });
    expect(verified.status).toBe(200);
    const signedIn = await e2e.app.app.request('/identity/me?audience=staff', {
      headers: { cookie: pair(sessionCookie(verified)) },
    });
    expect((await readJson(signedIn))?.id).toBe(staff.userId);
  });

  it('refuses a player on the staff audience and signs the player in on the player audience', async () => {
    const player = await newPlayer(e2e.app, 'split-audience-player');
    const sessionsBefore = await sessionCount(player.userId);

    const refused = await loginWithAudience(player.email, 'staff');
    expect(refused.status).toBe(403);
    expect((await readJson(refused)).data?.code).toBe('AUDIENCE_MISMATCH');
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect(await sessionCount(player.userId)).toBe(sessionsBefore);

    const accepted = await loginWithAudience(player.email, 'player');
    expect(accepted.status).toBe(200);
    const signedIn = await e2e.app.app.request('/identity/me?audience=player', {
      headers: { cookie: pair(sessionCookie(accepted)) },
    });
    expect((await readJson(signedIn))?.id).toBe(player.userId);
  });
});

async function loginWithAudience(email: string, audience: 'player' | 'staff') {
  return e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, audience }),
  });
}

async function sessionCount(userId: string) {
  const rows = await db()
    .select({ id: session.id })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())));
  return rows.length;
}

async function enrollTwoFactor(email: string) {
  const first = await login(email);
  const cookie = pair(sessionCookie(first));
  const enable = await e2e.app.app.request('/identity/2fa/enable', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ password: PASSWORD }),
  });
  expect(enable.status).toBe(200);
  const secret = secretFromTotpUri((await readJson(enable)).totpUri);
  const confirm = await e2e.app.app.request('/identity/2fa/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ code: totpCode(secret) }),
  });
  expect(confirm.status).toBe(200);
  return secret;
}

function setCookiesNamed(res: Response, name: string): string[] {
  return res.headers.getSetCookie().filter((cookie) => cookie.split('=')[0]?.endsWith(name));
}

const isDeletion = (cookie: string) => /;\s*max-age=0/i.test(cookie);
const hasDomain = (cookie: string) => /;\s*domain=/i.test(cookie);
const parentDomain = new RegExp(`;\\s*domain=\\.?${COOKIE_DOMAIN.replace('.', '\\.')}`, 'i');

function sessionCookie(res: Response): string {
  const [cookie] = setCookiesNamed(res, 'session_token').filter((c) => !isDeletion(c));
  if (!cookie) {
    throw new Error(`no session cookie in ${res.headers.getSetCookie().join(' | ')}`);
  }
  return cookie;
}

function expectParentDomainDeletions(res: Response) {
  for (const name of SESSION_COOKIES) {
    const deletions = setCookiesNamed(res, name).filter(isDeletion);
    expect(
      deletions.some((cookie) => parentDomain.test(cookie)),
      name,
    ).toBe(true);
  }
}

function expectNoDeletions(res: Response) {
  for (const name of SESSION_COOKIES) {
    expect(setCookiesNamed(res, name).filter(isDeletion), name).toEqual([]);
  }
}

const authCookies = (res: Response) =>
  res.headers.getSetCookie().filter((cookie) => cookie.startsWith('better-auth.'));

const pair = (cookie: string) => cookie.split(';')[0] ?? '';

async function login(email: string, password = PASSWORD) {
  return e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
}

describe('staff cookies with a parent cookie domain', () => {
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

  it('issues a host-only session cookie to staff and deletes the parent-domain ones', async () => {
    const staff = await newStaff(e2e.app, 'cookie-staff', 'admin');

    const res = await login(staff.email);

    expect(res.status).toBe(200);
    expect(hasDomain(sessionCookie(res))).toBe(false);
    for (const cookie of authCookies(res).filter((c) => !isDeletion(c))) {
      expect(hasDomain(cookie), cookie).toBe(false);
    }
    expectParentDomainDeletions(res);
  });

  it('keeps the two-factor challenge on the parent domain and issues the staff session host-only on completion', async () => {
    const staff = await newStaff(e2e.app, 'cookie-2fa', 'admin');
    const first = await login(staff.email);
    const cookie = pair(sessionCookie(first));
    const enable = await e2e.app.app.request('/identity/2fa/enable', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(enable.status).toBe(200);
    const secret = secretFromTotpUri((await readJson(enable)).totpUri);
    const confirm = await e2e.app.app.request('/identity/2fa/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ code: totpCode(secret) }),
    });
    expect(confirm.status).toBe(200);

    const challenged = await login(staff.email);

    expect(challenged.status).toBe(200);
    expect(setCookiesNamed(challenged, 'session_token').filter((c) => !isDeletion(c))).toEqual([]);
    const [challenge] = setCookiesNamed(challenged, 'two_factor');
    expect(challenge && parentDomain.test(challenge)).toBe(true);

    const verified = await e2e.app.app.request('/identity/2fa/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: pair(challenge ?? '') },
      body: JSON.stringify({ code: totpCode(secret, Date.now() + 30_000) }),
    });

    expect(verified.status).toBe(200);
    expect(hasDomain(sessionCookie(verified))).toBe(false);
    expectParentDomainDeletions(verified);
  });

  it('deletes the host-only staff session cookies on sign-out', async () => {
    const staff = await newStaff(e2e.app, 'cookie-logout', 'admin');
    const cookie = pair(sessionCookie(await login(staff.email)));

    const res = await e2e.app.app.request('/identity/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: '{}',
    });

    expect(res.status).toBe(200);
    for (const name of SESSION_COOKIES) {
      const deletions = setCookiesNamed(res, name).filter(isDeletion);
      expect(
        deletions.some((deletion) => !hasDomain(deletion)),
        name,
      ).toBe(true);
    }
  });

  it('keeps the parent domain on a player session cookie', async () => {
    const player = await newPlayer(e2e.app, 'cookie-player');

    const res = await login(player.email);

    expect(res.status).toBe(200);
    expect(parentDomain.test(sessionCookie(res))).toBe(true);
    expectNoDeletions(res);
  });

  it('keeps a re-issued staff session cookie host-only', async () => {
    const staff = await newStaff(e2e.app, 'cookie-reissue', 'admin');
    const cookie = pair(sessionCookie(await login(staff.email)));
    const headers = { 'content-type': 'application/json', cookie };

    const profile = await e2e.app.app.request('/identity/profile', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: 'Renamed Staff' }),
    });
    const password = await e2e.app.app.request('/identity/password/change', {
      method: 'POST',
      headers,
      body: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'password5678' }),
    });

    for (const res of [profile, password]) {
      expect(res.status).toBe(200);
      for (const issued of authCookies(res).filter((c) => !isDeletion(c))) {
        expect(hasDomain(issued), issued).toBe(false);
      }
    }
  });
  it('ends a staff session on sign-out', async () => {
    const staff = await newStaff(e2e.app, 'cookie-signout-me', 'admin');
    const cookie = pair(sessionCookie(await login(staff.email)));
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
    const staff = await newStaff(e2e.app, 'cookie-mixed-staff', 'super-admin');
    const player = await newPlayer(e2e.app, 'cookie-mixed-player');
    const staffCookie = pair(sessionCookie(await login(staff.email)));
    const playerCookie = pair(sessionCookie(await login(player.email)));

    await expectStaffRefused(
      await e2e.app.app.request('/wallet/balance', {
        headers: { cookie: `${staffCookie}; ${playerCookie}` },
      }),
      'mixed cookies',
    );
  });
});

describe('staff cookies without a parent cookie domain', () => {
  beforeAll(async () => {
    e2e = await bootE2e();
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('issues the staff session cookie without a domain and deletes nothing', async () => {
    const staff = await newStaff(e2e.app, 'cookie-plain', 'admin');

    const res = await login(staff.email);

    expect(res.status).toBe(200);
    expect(hasDomain(sessionCookie(res))).toBe(false);
    expectNoDeletions(res);
  });
});
