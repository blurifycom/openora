import { fileURLToPath } from 'node:url';
import { and, eq, gt, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRIZZLE, EVENT_BUS, loadExtensions } from '@openora/core/server';
import { account, session, user, verification } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import { countryRule } from '@openora/core/compliance/schema';
import {
  bootE2e,
  closeE2e,
  registerPlayer,
  registrationRequestHeaders,
  secretFromTotpUri,
  totpCode,
  type E2e,
} from '../index.js';

const WEB_ORIGIN = 'https://play.social.test';
const API_ORIGIN = 'https://api.social.test';
const SOCIAL_ENV = {
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-client-secret',
  AUTH_BASE_URL: API_ORIGIN,
  CORS_ORIGINS: WEB_ORIGIN,
} as const;
const CALLBACK_URL = `${WEB_ORIGIN}/welcome`;
const ERROR_CALLBACK_URL = `${WEB_ORIGIN}/sign-in`;
const BLOCKED_COUNTRY_IP = '203.0.113.30';
const BLOCKED_COUNTRY = 'TR';
const ALLOWED_COUNTRY_IP = '203.0.113.20';
const POLL_MS = 50;
const POLL_TIMEOUT_MS = 10_000;

const PROVIDER_PHOTO = 'https://lh3.googleusercontent.com/a/provider-photo';
const X_PROVIDER_PHOTO = 'https://pbs.twimg.com/profile_images/1/provider-photo.jpg';

type GoogleIdentity = { sub: string; email: string; emailVerified: boolean; name: string };
type XIdentity = { id: string; name: string; username: string; confirmedEmail?: string };
type Provider = 'google' | 'twitter';

let e2e: E2e;
let googleIdentity: GoogleIdentity | undefined;
let xIdentity: XIdentity | undefined;
let previousEnv: Record<string, string | undefined>;
const loginEvents: { userId: string; provider?: string | undefined }[] = [];
const linkEvents: { userId: string; provider: string }[] = [];

const realFetch = globalThis.fetch;

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function unsignedIdToken(identity: GoogleIdentity): string {
  const now = Math.floor(Date.now() / 1000);
  return [
    base64Url({ alg: 'RS256', typ: 'JWT', kid: 'test' }),
    base64Url({
      iss: 'https://accounts.google.com',
      aud: SOCIAL_ENV.GOOGLE_CLIENT_ID,
      sub: identity.sub,
      email: identity.email,
      email_verified: identity.emailVerified,
      name: identity.name,
      picture: PROVIDER_PHOTO,
      iat: now,
      exp: now + 3600,
    }),
    'signature',
  ].join('.');
}

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === 'string') {
    return new URL(input);
  }
  return input instanceof URL ? input : new URL(input.url);
}

function stubProviders() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = requestUrl(input);
    if (url.href === 'https://oauth2.googleapis.com/token' && googleIdentity) {
      return Response.json({
        access_token: 'google-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: unsignedIdToken(googleIdentity),
      });
    }
    if (url.href === 'https://api.x.com/2/oauth2/token' && xIdentity) {
      return Response.json({
        access_token: 'x-access-token',
        token_type: 'bearer',
        expires_in: 7200,
        scope: 'users.read tweet.read users.email',
      });
    }
    if (`${url.origin}${url.pathname}` === 'https://api.x.com/2/users/me' && xIdentity) {
      if (url.searchParams.get('user.fields') === 'confirmed_email') {
        return Response.json({
          data: xIdentity.confirmedEmail ? { confirmed_email: xIdentity.confirmedEmail } : {},
        });
      }
      return Response.json({
        data: {
          id: xIdentity.id,
          name: xIdentity.name,
          username: xIdentity.username,
          profile_image_url: X_PROVIDER_PHOTO,
        },
      });
    }
    return realFetch(input, init);
  });
}

function cookiesFrom(res: Response): string[] {
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .filter((pair) => {
      const [, value = ''] = pair.split('=');
      return value.length > 0;
    });
}

function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

function uniqueEmail(prefix: string): string {
  return `${uniqueId(prefix)}@social.test`;
}

function nextIp(): string {
  return registrationRequestHeaders()['x-real-ip'] ?? '198.18.255.1';
}

async function startSignIn(provider: Provider, ip: string) {
  return e2e.app.app.request('/identity/social/sign-in', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify({
      provider,
      acceptedTerms: true,
      acceptedAge: true,
      callbackURL: CALLBACK_URL,
      errorCallbackURL: ERROR_CALLBACK_URL,
      timezone: 'Europe/Warsaw',
    }),
  });
}

async function socialSignIn(
  provider: Provider,
  {
    ip = nextIp(),
    callbackIp = ip,
    beforeCallback,
  }: { ip?: string; callbackIp?: string; beforeCallback?: (state: string) => Promise<void> } = {},
) {
  const start = await startSignIn(provider, ip);
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get('state');
  if (!state) {
    throw new Error(`no state in the authorization url ${url}`);
  }
  await beforeCallback?.(state);
  const callback = await e2e.app.app.request(
    `/api/auth/callback/${provider}?code=provider-code&state=${encodeURIComponent(state)}`,
    { headers: { cookie: cookiesFrom(start).join('; '), 'x-real-ip': callbackIp } },
  );
  expect(callback.status).toBe(302);
  const location = new URL(callback.headers.get('location') ?? '');
  return { location, cookie: cookiesFrom(callback).join('; '), authorizationUrl: new URL(url) };
}

async function currentUser(cookie: string): Promise<{ id: string } | null> {
  const res = await e2e.app.app.request('/identity/me', { headers: { cookie } });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string } | null;
}

function db() {
  return e2e.app.container.get(DRIZZLE).db;
}

async function userByEmail(email: string) {
  const [row] = await db().select().from(user).where(eq(user.email, email.toLowerCase()));
  return row;
}

async function liveSessions(userId: string) {
  return db()
    .select({ id: session.id })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())));
}

async function registeredEvent(userId: string) {
  const rows = await db().execute<{ payload: Record<string, unknown> }>(
    sql`select payload from event_outbox where topic = 'identity.user.registered' and payload->>'userId' = ${userId}`,
  );
  return rows.rows[0]?.payload;
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  for (;;) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function socialPlayer(name = 'Social Player') {
  const email = uniqueEmail('social');
  googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name };
  const { location, cookie } = await socialSignIn('google');
  expect(location.href).toBe(CALLBACK_URL);
  const created = await userByEmail(email);
  if (!created) {
    throw new Error('social sign-up created no user');
  }
  return { email, userId: created.id, cookie };
}

describe('social sign-in', () => {
  beforeAll(async () => {
    previousEnv = Object.fromEntries(Object.keys(SOCIAL_ENV).map((key) => [key, process.env[key]]));
    Object.assign(process.env, SOCIAL_ENV);
    e2e = await bootE2e({
      plugins: [
        ...(await loadExtensions()),
        {
          id: 'testing-geo-ip',
          path: fileURLToPath(new URL('../test-geo-ip-plugin.ts', import.meta.url)),
        },
      ],
    });
    e2e.app.container.get(EVENT_BUS).on('identity.user.login', async (payload) => {
      loginEvents.push(payload);
    });
    e2e.app.container.get(EVENT_BUS).on('identity.social_account.linked', async (payload) => {
      linkEvents.push(payload);
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await closeE2e(e2e);
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  beforeEach(() => {
    googleIdentity = undefined;
    xIdentity = undefined;
    stubProviders();
  });

  it('lists the providers whose credentials are configured', async () => {
    const res = await e2e.app.app.request('/identity/social/providers');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ providers: ['google', 'twitter'] });
  });

  it('hands back the provider authorization url with the callback on this api', async () => {
    googleIdentity = {
      sub: uniqueId('google'),
      email: uniqueEmail('url'),
      emailVerified: true,
      name: 'Url',
    };
    const res = await startSignIn('google', nextIp());
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const authorization = new URL(url);
    expect(authorization.origin).toBe('https://accounts.google.com');
    expect(authorization.searchParams.get('redirect_uri')).toBe(
      `${API_ORIGIN}/api/auth/callback/google`,
    );
  });

  it('asks X for the profile and email scopes but never offline access', async () => {
    xIdentity = { id: uniqueId('x'), name: 'Scope', username: 'scope' };
    const res = await startSignIn('twitter', nextIp());
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const scopes = (new URL(url).searchParams.get('scope') ?? '').split(' ').sort();
    expect(scopes).toEqual(['tweet.read', 'users.email', 'users.read']);
  });

  it('ignores provider scopes a client adds to the sign-in start', async () => {
    xIdentity = { id: uniqueId('x'), name: 'Scope', username: 'scope' };
    const res = await e2e.app.app.request('/identity/social/sign-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': nextIp() },
      body: JSON.stringify({
        provider: 'twitter',
        acceptedTerms: true,
        acceptedAge: true,
        callbackURL: CALLBACK_URL,
        errorCallbackURL: ERROR_CALLBACK_URL,
        scopes: ['offline.access'],
      }),
    });
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(new URL(url).searchParams.get('scope')).not.toContain('offline.access');
  });

  it.each(['/api/auth/sign-in/social', '/api/auth/link-social'])(
    'does not expose the provider auth endpoint %s',
    async (path) => {
      const res = await e2e.app.app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: WEB_ORIGIN },
        body: JSON.stringify({
          provider: 'twitter',
          callbackURL: CALLBACK_URL,
          scopes: ['offline.access'],
        }),
      });
      expect(res.status).toBe(404);
    },
  );

  it('signs up a new google player with consent, the registered event and a session', async () => {
    const email = uniqueEmail('new-google');
    const ip = nextIp();
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Ada Lovelace' };

    const { location, cookie } = await socialSignIn('google', { ip });

    expect(location.href).toBe(CALLBACK_URL);
    const created = await userByEmail(email);
    expect(created).toMatchObject({ emailVerified: true, role: 'player' });
    expect(created?.username).toMatch(/^player\d{8}$/);
    expect(created?.name).toBe(created?.username);
    expect(created?.image).toBeNull();
    expect((await currentUser(cookie))?.id).toBe(created?.id);
    const [playerRow] = await db()
      .select()
      .from(player)
      .where(eq(player.userId, created?.id ?? ''));
    expect(playerRow).toMatchObject({ termsVersion: 'test-v1', registrationIp: ip });
    expect(playerRow?.termsAcceptedAt).toBeInstanceOf(Date);
    expect(await registeredEvent(created?.id ?? '')).toMatchObject({
      userId: created?.id,
      playerId: playerRow?.id,
      provider: 'google',
      termsVersion: 'test-v1',
      acceptedTerms: true,
      acceptedAge: true,
    });
    expect(
      await waitFor(() =>
        loginEvents.find((event) => event.userId === created?.id && event.provider === 'google'),
      ),
    ).toBeDefined();
  });

  it('links google to an existing account when both sides have the email verified', async () => {
    const email = uniqueEmail('link');
    const userId = await registerPlayer(e2e.app, { email });
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Linker' };

    const { location, cookie } = await socialSignIn('google');

    expect(location.href).toBe(CALLBACK_URL);
    expect((await currentUser(cookie))?.id).toBe(userId);
    const linked = await db()
      .select({ providerId: account.providerId })
      .from(account)
      .where(eq(account.userId, userId));
    expect(linked.map((row) => row.providerId).sort()).toEqual(['credential', 'google']);
    expect(
      await waitFor(() =>
        linkEvents.find((event) => event.userId === userId && event.provider === 'google'),
      ),
    ).toBeDefined();
  });

  it('refuses to link google to a staff account and links nothing', async () => {
    const email = uniqueEmail('staff');
    const userId = await registerPlayer(e2e.app, { email });
    await db().update(user).set({ role: 'admin' }).where(eq(user.id, userId));
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Staff' };
    const before = (await liveSessions(userId)).length;

    const { location, cookie } = await socialSignIn('google');

    expect(`${location.origin}${location.pathname}`).toBe(ERROR_CALLBACK_URL);
    expect(location.searchParams.get('error')).toBe('account_restricted');
    expect(await currentUser(cookie)).toBeNull();
    expect(await liveSessions(userId)).toHaveLength(before);
    const linked = await db()
      .select({ providerId: account.providerId })
      .from(account)
      .where(eq(account.userId, userId));
    expect(linked.map((row) => row.providerId)).toEqual(['credential']);
  });

  it('refuses to link when the provider reports the email unverified', async () => {
    const email = uniqueEmail('unverified-provider');
    const userId = await registerPlayer(e2e.app, { email });
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: false, name: 'Spoof' };

    const { location, cookie } = await socialSignIn('google');

    expect(`${location.origin}${location.pathname}`).toBe(ERROR_CALLBACK_URL);
    expect(location.searchParams.get('error')).toBe('account_not_linked');
    expect(await currentUser(cookie)).toBeNull();
    const linked = await db()
      .select({ providerId: account.providerId })
      .from(account)
      .where(eq(account.userId, userId));
    expect(linked.map((row) => row.providerId)).toEqual(['credential']);
  });

  it('refuses to link to an existing account whose own email is unverified', async () => {
    const email = uniqueEmail('unverified-local');
    await registerPlayer(e2e.app, { email, verifyEmail: false });
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Squatter' };

    const { location } = await socialSignIn('google');

    expect(location.searchParams.get('error')).toBe('account_not_linked');
  });

  it('refuses an x account that shares no email and creates nothing', async () => {
    const id = uniqueId('x');
    xIdentity = { id, name: 'No Mail', username: 'nomail' };

    const { location, cookie } = await socialSignIn('twitter');

    expect(`${location.origin}${location.pathname}`).toBe(ERROR_CALLBACK_URL);
    expect(location.searchParams.get('error')).toBe('email_not_found');
    expect(await currentUser(cookie)).toBeNull();
    const accounts = await db().select().from(account).where(eq(account.accountId, id));
    expect(accounts).toHaveLength(0);
  });

  it('signs up a new x player from the confirmed email', async () => {
    const email = uniqueEmail('new-x');
    xIdentity = {
      id: uniqueId('x'),
      name: 'Grace Hopper',
      username: 'ghopper',
      confirmedEmail: email,
    };

    const { location, cookie } = await socialSignIn('twitter');

    expect(location.href).toBe(CALLBACK_URL);
    const created = await userByEmail(email);
    expect((await currentUser(cookie))?.id).toBe(created?.id);
    expect(created?.username).toMatch(/^player\d{8}$/);
    expect(created?.image).toBeNull();
    expect(await registeredEvent(created?.id ?? '')).toMatchObject({ provider: 'twitter' });
  });

  it('creates nothing for a new sign-up whose provider email is unverified', async () => {
    const email = uniqueEmail('unverified-new');
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: false, name: 'Pending' };

    const { location, cookie } = await socialSignIn('google');

    expect(`${location.origin}${location.pathname}`).toBe(ERROR_CALLBACK_URL);
    expect(location.searchParams.get('error')).toBe('provider_email_unverified');
    expect(location.searchParams.has('email')).toBe(false);
    expect(await currentUser(cookie)).toBeNull();
    expect(await userByEmail(email)).toBeUndefined();
    const accounts = await db()
      .select()
      .from(account)
      .where(eq(account.accountId, googleIdentity.sub));
    expect(accounts).toHaveLength(0);
  });

  it('creates nothing for a sign-up that finishes from a blocked country', async () => {
    const email = uniqueEmail('geo-callback');
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Traveller' };
    await db().insert(countryRule).values({ countryCode: BLOCKED_COUNTRY, action: 'block' });
    try {
      const { location, cookie } = await socialSignIn('google', {
        ip: ALLOWED_COUNTRY_IP,
        callbackIp: BLOCKED_COUNTRY_IP,
      });

      expect(location.searchParams.get('error')).toBe('registration_unavailable');
      expect(await currentUser(cookie)).toBeNull();
      expect(await userByEmail(email)).toBeUndefined();
    } finally {
      await db().delete(countryRule).where(eq(countryRule.countryCode, BLOCKED_COUNTRY));
    }
  });

  it('rate limits starts from one ip', async () => {
    const ip = nextIp();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push((await startSignIn('google', ip)).status);
    }
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
  });

  it('refuses to start from a blocked country', async () => {
    await db().insert(countryRule).values({ countryCode: BLOCKED_COUNTRY, action: 'block' });
    try {
      const res = await startSignIn('google', BLOCKED_COUNTRY_IP);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ message: 'Registration is unavailable' });
    } finally {
      await db().delete(countryRule).where(eq(countryRule.countryCode, BLOCKED_COUNTRY));
    }
  });

  it('refuses a callback url outside the trusted origins', async () => {
    const res = await e2e.app.app.request('/identity/social/sign-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': nextIp() },
      body: JSON.stringify({
        provider: 'google',
        acceptedTerms: true,
        acceptedAge: true,
        callbackURL: 'https://attacker.test/steal',
        errorCallbackURL: ERROR_CALLBACK_URL,
      }),
    });
    expect(res.status).toBe(400);
  });

  it('refuses a start without both consents', async () => {
    const res = await e2e.app.app.request('/identity/social/sign-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': nextIp() },
      body: JSON.stringify({
        provider: 'google',
        acceptedTerms: true,
        acceptedAge: false,
        callbackURL: CALLBACK_URL,
        errorCallbackURL: ERROR_CALLBACK_URL,
      }),
    });
    expect(res.status).toBe(400);
  });

  it('refuses a responsible-gambling blocked player and revokes the session', async () => {
    const { userId } = await socialPlayer();
    await db().update(user).set({ rgBlocked: true }).where(eq(user.id, userId));
    const { location, cookie } = await socialSignIn('google');

    expect(location.searchParams.get('error')).toBe('account_restricted');
    expect(await currentUser(cookie)).toBeNull();
    expect(await liveSessions(userId)).toHaveLength(0);
  });

  it('refuses a locked-out account', async () => {
    const { userId } = await socialPlayer();
    await db()
      .update(user)
      .set({ lockoutUntil: new Date(Date.now() + 60_000) })
      .where(eq(user.id, userId));
    const before = (await liveSessions(userId)).length;

    const { location, cookie } = await socialSignIn('google');

    expect(location.searchParams.get('error')).toBe('account_restricted');
    expect(await currentUser(cookie)).toBeNull();
    expect(await liveSessions(userId)).toHaveLength(before);
  });

  it('refuses an inactive account', async () => {
    const { userId } = await socialPlayer();
    await db().update(user).set({ isActive: false }).where(eq(user.id, userId));

    const { location, cookie } = await socialSignIn('google');

    expect(location.searchParams.get('error')).toBe('account_restricted');
    expect(await currentUser(cookie)).toBeNull();
    expect(await liveSessions(userId)).toHaveLength(0);
  });

  it('leaves a two-factor account with a challenge and no session', async () => {
    const { userId } = await socialPlayer();
    await db().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId));
    const before = (await liveSessions(userId)).length;

    const { location, cookie } = await socialSignIn('google');

    expect(location.searchParams.get('error')).toBe('two_factor_required');
    expect(location.searchParams.get('twoFactorMethod')).toBe('app');
    expect(cookie).toMatch(/two_factor=/);
    expect(await currentUser(cookie)).toBeNull();
    expect(await liveSessions(userId)).toHaveLength(before);
    const challenges = await db()
      .select({ identifier: verification.identifier })
      .from(verification)
      .where(and(eq(verification.value, userId), like(verification.identifier, '2fa-%')));
    expect(challenges.length).toBeGreaterThan(0);
  });

  it('completes a two-factor challenge from a social sign-in with an authenticator code', async () => {
    const email = uniqueEmail('totp');
    const password = 'password1234';
    const userId = await registerPlayer(e2e.app, { email, password });
    const login = await e2e.app.app.request('/identity/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(login.status).toBe(200);
    const sessionCookie = cookiesFrom(login).join('; ');
    const enable = await e2e.app.app.request('/identity/2fa/enable', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({ password }),
    });
    expect(enable.status).toBe(200);
    const { totpUri } = (await enable.json()) as { totpUri: string };
    const secret = secretFromTotpUri(totpUri);
    const confirm = await e2e.app.app.request('/identity/2fa/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({ code: totpCode(secret) }),
    });
    expect(confirm.status).toBe(200);
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Totp' };

    const { location, cookie } = await socialSignIn('google');

    expect(location.searchParams.get('error')).toBe('two_factor_required');
    const verify = await e2e.app.app.request('/identity/2fa/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ code: totpCode(secret, Date.now() + 30_000) }),
    });
    expect(verify.status).toBe(200);
    expect((await currentUser(cookiesFrom(verify).join('; ')))?.id).toBe(userId);
  });

  it('names the email delivery method on a two-factor redirect', async () => {
    const { userId } = await socialPlayer();
    await db()
      .update(user)
      .set({ twoFactorEnabled: true, twoFactorMethod: 'email' })
      .where(eq(user.id, userId));

    const { location, cookie } = await socialSignIn('google');

    expect(location.origin + location.pathname).toBe(ERROR_CALLBACK_URL);
    expect(location.searchParams.get('error')).toBe('two_factor_required');
    expect(location.searchParams.get('twoFactorMethod')).toBe('email');
    expect(await currentUser(cookie)).toBeNull();
  });

  it('carries no delivery method on a refusal', async () => {
    const { userId } = await socialPlayer();
    await db()
      .update(user)
      .set({ isActive: false, twoFactorEnabled: true, twoFactorMethod: 'email' })
      .where(eq(user.id, userId));

    const { location } = await socialSignIn('google');

    expect(location.searchParams.get('error')).toBe('account_restricted');
    expect(location.searchParams.has('twoFactorMethod')).toBe(false);
  });

  it('signs in an account that must set up two-factor into a setup-only session', async () => {
    const { userId } = await socialPlayer();
    await db()
      .update(user)
      .set({ requireTwoFactorOnLogin: true, twoFactorEnabled: false, twoFactorMethod: null })
      .where(eq(user.id, userId));

    const { location, cookie } = await socialSignIn('google');

    expect(location.href).toBe(CALLBACK_URL);
    expect(await currentUser(cookie)).toMatchObject({ id: userId });
    const guarded = await e2e.app.app.request('/wallet/balance', { headers: { cookie } });
    expect(guarded.status).toBe(403);
    expect(await guarded.json()).toMatchObject({
      data: { reason: 'two_factor_setup_required' },
    });
  });

  it('never derives the username from the provider name or the email', async () => {
    const email = `jane.doe.${Date.now()}@social.test`;
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Jane Doe' };

    const { location } = await socialSignIn('google');

    expect(location.href).toBe(CALLBACK_URL);
    const created = await userByEmail(email);
    expect(created?.username).toMatch(/^player\d{8}$/);
    expect(created?.name).toBe(created?.username);
  });

  it('keeps the generated username, name and avatar when the provider profile changes', async () => {
    const email = uniqueEmail('stable');
    const sub = uniqueId('google');
    googleIdentity = { sub, email, emailVerified: true, name: 'First Name' };
    await socialSignIn('google');
    const before = await userByEmail(email);

    googleIdentity = { sub, email, emailVerified: true, name: 'Second Name' };
    const { location } = await socialSignIn('google');

    expect(location.href).toBe(CALLBACK_URL);
    const after = await userByEmail(email);
    expect(after).toMatchObject({
      username: before?.username,
      name: before?.name,
      image: null,
    });
  });

  it('keeps the avatar of an existing player when google is linked', async () => {
    const email = uniqueEmail('link-avatar');
    const userId = await registerPlayer(e2e.app, { email });
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Linker' };
    const before = await userByEmail(email);

    await socialSignIn('google');

    const after = await userByEmail(email);
    expect(after).toMatchObject({ id: userId, username: before?.username, image: before?.image });
    expect(after?.image).toBeNull();
  });

  it('reports a social player as having no password and the provider as linked', async () => {
    const { cookie } = await socialPlayer();
    const res = await e2e.app.app.request('/identity/security/me', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hasPassword: false, linkedProviders: ['google'] });
  });

  it('reports a password player who links google as having both', async () => {
    const email = uniqueEmail('both');
    await registerPlayer(e2e.app, { email });
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Both' };
    const { cookie } = await socialSignIn('google');
    const res = await e2e.app.app.request('/identity/security/me', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hasPassword: true, linkedProviders: ['google'] });
  });

  it('refuses a sign-up whose state lost its consent context', async () => {
    const email = uniqueEmail('no-context');
    googleIdentity = { sub: uniqueId('google'), email, emailVerified: true, name: 'Ghost' };

    const { location, cookie } = await socialSignIn('google', {
      beforeCallback: async (state) => {
        const identifier = `auth-state:${state}`;
        const [row] = await db()
          .select({ value: verification.value })
          .from(verification)
          .where(eq(verification.identifier, identifier));
        const stored = JSON.parse(row?.value ?? '{}') as Record<string, unknown>;
        delete stored['serverContext'];
        await db()
          .update(verification)
          .set({ value: JSON.stringify(stored) })
          .where(eq(verification.identifier, identifier));
      },
    });

    expect(location.searchParams.get('error')).toBe('registration_unavailable');
    expect(await currentUser(cookie)).toBeNull();
    expect(await userByEmail(email)).toBeUndefined();
  });
});
