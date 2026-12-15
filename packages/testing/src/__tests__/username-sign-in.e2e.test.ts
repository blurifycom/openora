import { randomInt } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { player } from '@openora/core/pam/schema/profile';
import {
  asAdmin,
  bootE2e,
  capturedEmailsFor,
  closeE2e,
  flushAudit,
  readJson,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';

const PASSWORD = 'password1234';
const WRONG_PASSWORD = 'not the password 123';
const MAX_ATTEMPTS = 5;

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e({ plugins: await loadExtensions() });
  admin = await asAdmin(e2e.app.app);
});

afterAll(async () => {
  await closeE2e(e2e);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

type Identifier = { email: string } | { username: string };
type Visitor = { address: string; userAgent?: string; cookie?: string };

function visitorAddress(): string {
  return `198.18.${randomInt(1, 255)}.${randomInt(1, 255)}`;
}

function newVisitor(overrides: Partial<Visitor> = {}): Visitor {
  return { address: visitorAddress(), ...overrides };
}

function send(method: 'GET' | 'POST', path: string, visitor: Visitor, body?: unknown) {
  return e2e.app.app.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-real-ip': visitor.address,
      ...(visitor.userAgent === undefined ? {} : { 'user-agent': visitor.userAgent }),
      ...(visitor.cookie === undefined ? {} : { cookie: visitor.cookie }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function signIn(identifier: Identifier, password = PASSWORD, visitor = newVisitor()) {
  return send('POST', '/identity/login', visitor, { ...identifier, password });
}

async function refusal(identifier: Identifier, password: string, visitor = newVisitor()) {
  const response = await signIn(identifier, password, visitor);
  return { status: response.status, body: await readJson(response) };
}

function cookieOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

async function currentUserId(cookie: string): Promise<string | null> {
  const me = await readJson(await send('GET', '/identity/me', newVisitor({ cookie })));
  return me === null ? null : me.id;
}

async function usernamePlayer(username = uniqueUsername('player')) {
  const email = `${username.toLowerCase()}@e2e.test`;
  const account = await registerAndMaterializePlayer(e2e.app, { email, username });
  return { ...account, email, username };
}

async function failUntilLocked(visitor: Visitor, usernames: readonly string[]) {
  const remaining: unknown[] = [];
  for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
    const refused = await refusal(
      { username: usernames[attempt % usernames.length] ?? '' },
      WRONG_PASSWORD,
      visitor,
    );
    expect(refused.status).toBe(401);
    remaining.push(refused.body.data.attemptsRemaining);
  }
  const locking = await refusal(
    { username: usernames[MAX_ATTEMPTS % usernames.length] ?? '' },
    WRONG_PASSWORD,
    visitor,
  );
  expect(locking.status).toBe(401);
  expect(locking.body.data.code).toBe('ACCOUNT_LOCKED');
  return remaining;
}

function codeIn(text: string | undefined): string {
  const code = /\b(\d{6})\b/.exec(text ?? '')?.[1];
  if (!code) {
    throw new Error(`no six-digit code in mail: ${text}`);
  }
  return code;
}

function twoFactorMailsFor(email: string) {
  return capturedEmailsFor(email).filter((mail) => /two-factor/i.test(mail.text));
}

async function codeMailedAfter(email: string, before: number): Promise<string> {
  await expect
    .poll(() => twoFactorMailsFor(email).length, { timeout: 15_000 })
    .toBeGreaterThan(before);
  return codeIn(twoFactorMailsFor(email)[0]?.text);
}

describe('sign-in with a username as well as an email', () => {
  it('signs the same player in by email and by username, with a live session on the username sign-in', async () => {
    const account = await usernamePlayer();

    const byEmail = await signIn({ email: account.email });
    expect(byEmail.status).toBe(200);
    expect((await readJson(byEmail)).user.id).toBe(account.userId);

    const byUsername = await signIn({ username: account.username });
    expect(byUsername.status).toBe(200);
    expect((await readJson(byUsername)).user.id).toBe(account.userId);
    expect(await currentUserId(cookieOf(byUsername))).toBe(account.userId);
  });

  it('matches the username whatever its letter case', async () => {
    const username = `AleLep${randomInt(10 ** 6, 10 ** 7)}`;
    const account = await usernamePlayer(username);

    for (const typed of [username, username.toLowerCase(), username.toUpperCase()]) {
      const response = await signIn({ username: typed });
      expect(response.status).toBe(200);
      expect((await readJson(response)).user.id).toBe(account.userId);
    }
  });

  it('refuses unknown and known usernames and emails with the same status, code, message and attempts left', async () => {
    const account = await usernamePlayer();
    const suffix = randomInt(10 ** 9, 10 ** 10);
    const attempts: Array<[Identifier, string]> = [
      [{ username: `nobody${suffix}` }, PASSWORD],
      [{ username: account.username }, WRONG_PASSWORD],
      [{ email: `nobody${suffix}@e2e.test` }, PASSWORD],
      [{ email: account.email }, WRONG_PASSWORD],
    ];

    const outcomes = [];
    for (const [identifier, password] of attempts) {
      const outcome = await refusal(identifier, password);
      expect(outcome.status).toBe(401);
      expect(outcome.body.data.code).toBe('INVALID_EMAIL_OR_PASSWORD');
      expect(outcome.body.data.attemptsRemaining).toBe(MAX_ATTEMPTS - 1);
      outcomes.push(outcome);
    }
    const [first, ...rest] = outcomes;
    expect(rest).toHaveLength(3);
    for (const outcome of rest) {
      expect(outcome).toEqual(first);
    }
  });

  it('locks a username after five wrong passwords in any letter case, and the email still signs in', async () => {
    const username = `AleLep${randomInt(10 ** 6, 10 ** 7)}`;
    const account = await usernamePlayer(username);
    const visitor = newVisitor();

    const remaining = await failUntilLocked(visitor, [
      username,
      username.toLowerCase(),
      username.toUpperCase(),
    ]);
    expect(remaining).toEqual([4, 3, 2, 1]);

    for (const typed of [username, username.toLowerCase(), username.toUpperCase()]) {
      const refused = await refusal({ username: typed }, PASSWORD, visitor);
      expect(refused.status).toBe(401);
      expect(refused.body.data.code).toBe('ACCOUNT_LOCKED');
    }
    const fromAnotherAddress = await refusal(
      { username: username.toLowerCase() },
      PASSWORD,
      newVisitor(),
    );
    expect(fromAnotherAddress.body.data.code).toBe('ACCOUNT_LOCKED');

    const byEmail = await signIn({ email: account.email }, PASSWORD, newVisitor());
    expect(byEmail.status).toBe(200);
    expect((await readJson(byEmail)).user.id).toBe(account.userId);
  });

  it('wrong passwords by username never lock the email sign-in of that player', async () => {
    const account = await usernamePlayer();
    const visitor = newVisitor();
    await failUntilLocked(visitor, [account.username]);

    const wrong = await refusal({ email: account.email }, WRONG_PASSWORD, visitor);
    expect(wrong.status).toBe(401);
    expect(wrong.body.data.code).toBe('INVALID_EMAIL_OR_PASSWORD');
    expect(wrong.body.data.attemptsRemaining).toBe(MAX_ATTEMPTS - 1);

    const response = await signIn({ email: account.email }, PASSWORD, visitor);
    expect(response.status).toBe(200);
    expect((await readJson(response)).user.id).toBe(account.userId);
  });

  it('an unknown username locks after five attempts with a future lock end, like a real one', async () => {
    const username = `ghost${randomInt(10 ** 8, 10 ** 9)}`;
    const visitor = newVisitor();

    const remaining = await failUntilLocked(visitor, [username]);
    expect(remaining).toEqual([4, 3, 2, 1]);

    const refused = await refusal({ username }, PASSWORD, visitor);
    expect(refused.body.data.code).toBe('ACCOUNT_LOCKED');
    expect(Date.parse(refused.body.data.lockoutUntil)).toBeGreaterThan(Date.now());
  });

  it('refuses a sign-in that names both or neither of email and username, or an invalid username', async () => {
    const account = await usernamePlayer();
    const visitor = newVisitor();

    const both = await send('POST', '/identity/login', visitor, {
      email: account.email,
      username: account.username,
      password: PASSWORD,
    });
    expect(both.status).toBe(400);

    const neither = await send('POST', '/identity/login', visitor, { password: PASSWORD });
    expect(neither.status).toBe(400);

    const invalid = await signIn({ username: 'john doe' }, PASSWORD, visitor);
    expect(invalid.status).toBe(400);
  });

  it('answers a locked real username and a locked unknown one with the same refusal', async () => {
    const account = await usernamePlayer();
    const ghost = `ghost${randomInt(10 ** 8, 10 ** 9)}`;
    const visitor = newVisitor();

    await failUntilLocked(visitor, [account.username]);
    await failUntilLocked(visitor, [ghost]);

    const real = await refusal({ username: account.username }, PASSWORD, visitor);
    const unknown = await refusal({ username: ghost }, PASSWORD, visitor);

    expect(real.status).toBe(401);
    expect(unknown.status).toBe(real.status);
    expect(real.body.data.code).toBe('ACCOUNT_LOCKED');
    expect(unknown.body.data.code).toBe('ACCOUNT_LOCKED');
    expect(unknown.body.message).toBe(real.body.message);
    expect(Object.keys(unknown.body).sort()).toEqual(Object.keys(real.body).sort());
    expect(Date.parse(real.body.data.lockoutUntil)).toBeGreaterThan(Date.now());
    expect(Date.parse(unknown.body.data.lockoutUntil)).toBeGreaterThan(Date.now());
  });

  it('refuses a suspended, closed or self-excluded player by username as by email', async () => {
    const states: Array<
      [string, (account: { userId: string; playerId: string }) => Promise<void>]
    > = [
      [
        'suspended',
        async (account) => {
          await db()
            .update(player)
            .set({ status: 'suspended' })
            .where(eq(player.id, account.playerId));
        },
      ],
      [
        'closed',
        async (account) => {
          await db()
            .update(player)
            .set({ status: 'closed' })
            .where(eq(player.id, account.playerId));
        },
      ],
      [
        'self-excluded',
        async (account) => {
          const res = await admin.post(`/compliance/players/${account.userId}/self-exclusion`, {
            isPermanent: false,
            durationMonths: 6,
            reason: 'player request',
            confirm: true,
          });
          expect(res.status).toBe(200);
        },
      ],
    ];

    for (const [state, apply] of states) {
      const account = await usernamePlayer();
      await apply(account);

      const byEmail = await refusal({ email: account.email }, PASSWORD);
      const byUsername = await refusal({ username: account.username }, PASSWORD);
      expect(byEmail.status).toBe(403);
      expect(byUsername, state).toEqual(byEmail);

      const wrong = await refusal({ username: account.username }, WRONG_PASSWORD);
      expect(wrong.status).toBe(401);
      expect(wrong.body.data.code).toBe('INVALID_EMAIL_OR_PASSWORD');
      expect(wrong.body.data.accountStatus).toBeUndefined();
    }
  });

  it('refuses malformed usernames as invalid without counting an attempt', async () => {
    const username = `ghost${randomInt(10 ** 8, 10 ** 9)}`;
    const visitor = newVisitor();
    const malformed = [
      ' ',
      'ab',
      'john doe',
      'a'.repeat(21),
      `${username} `,
      'jürgen',
      'x'.repeat(5000),
    ];

    for (const identifier of malformed) {
      const response = await signIn({ username: identifier }, WRONG_PASSWORD, visitor);
      expect(response.status).toBe(400);
    }

    const first = await refusal({ username }, WRONG_PASSWORD, visitor);
    expect(first.body.data.attemptsRemaining).toBe(MAX_ATTEMPTS - 1);
  });

  describe('with email two-factor enabled', () => {
    it('answers a username sign-in with the emailed-code step, and only the right code starts a session', async () => {
      const account = await usernamePlayer();
      const before = twoFactorMailsFor(account.email).length;
      const enabled = await account.client.post('/identity/2fa/enable', {
        password: PASSWORD,
        method: 'email',
      });
      expect(enabled.status).toBe(200);
      const setup = await account.client.post('/identity/2fa/verify', {
        code: await codeMailedAfter(account.email, before),
        method: 'otp',
        trustDevice: false,
      });
      expect(setup.status).toBe(200);

      const visitor = newVisitor();
      const challenge = await signIn({ username: account.username }, PASSWORD, visitor);
      expect(challenge.status).toBe(200);
      expect((await readJson(challenge)).twoFactorRedirect).toBe(true);
      let pending = cookieOf(challenge);
      expect(await currentUserId(pending)).toBeNull();

      const sentBefore = twoFactorMailsFor(account.email).length;
      const sent = await send('POST', '/identity/2fa/otp/send', newVisitor({ cookie: pending }));
      expect(sent.status).toBe(200);
      pending = cookieOf(sent) || pending;
      const code = await codeMailedAfter(account.email, sentBefore);
      const wrong = await send('POST', '/identity/2fa/verify', newVisitor({ cookie: pending }), {
        code: code === '000000' ? '111111' : '000000',
        method: 'otp',
        trustDevice: false,
      });
      expect(wrong.ok).toBe(false);
      pending = cookieOf(wrong) || pending;
      expect(await currentUserId(pending)).toBeNull();

      const rightBefore = twoFactorMailsFor(account.email).length;
      const resent = await send('POST', '/identity/2fa/otp/send', newVisitor({ cookie: pending }));
      expect(resent.status).toBe(200);
      pending = cookieOf(resent) || pending;
      const right = await send('POST', '/identity/2fa/verify', newVisitor({ cookie: pending }), {
        code: await codeMailedAfter(account.email, rightBefore),
        method: 'otp',
        trustDevice: false,
      });
      expect(right.status).toBe(200);
      expect(await currentUserId(cookieOf(right))).toBe(account.userId);
    });
  });

  it('writes failed username and email sign-ins and the lockout to the audit log', async () => {
    const byEmail = await usernamePlayer();
    const byUsername = await usernamePlayer();
    const paths: Array<{ label: string; account: typeof byEmail; identifier: Identifier }> = [
      { label: 'email', account: byEmail, identifier: { email: byEmail.email } },
      { label: 'username', account: byUsername, identifier: { username: byUsername.username } },
    ];

    for (const { label, account, identifier } of paths) {
      const visitor = newVisitor({
        userAgent: `username-sign-in-audit-${label}/${randomInt(10 ** 6, 10 ** 7)}`,
      });
      const rows = async (action: string) => {
        await flushAudit(e2e.app);
        return db()
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.action, action), eq(auditLog.ip, visitor.address)));
      };

      for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
        expect((await refusal(identifier, WRONG_PASSWORD, visitor)).status).toBe(401);
      }
      await expect
        .poll(async () => (await rows('identity.user.login.failed')).length, { timeout: 15_000 })
        .toBe(MAX_ATTEMPTS - 1);
      const failed = await rows('identity.user.login.failed');
      for (const entry of failed) {
        expect(entry.actorType).toBe('system');
        expect(entry.resourceType).toBe('identity');
        expect(entry.result).toBe('failure');
        expect(entry.userAgent).toBe(visitor.userAgent);
        expect(entry.after).toMatchObject({ reason: 'invalid_credentials', ip: visitor.address });
        expect(entry.after).toMatchObject({ email: account.email });
      }
      expect(failed.map((entry) => entry.after?.attemptsRemaining)).toEqual(
        expect.arrayContaining([1, 2, 3, 4]),
      );
      expect(failed.map((entry) => entry.after?.username)).toEqual(
        failed.map(() => ('username' in identifier ? byUsername.username : undefined)),
      );

      const locking = await refusal(identifier, WRONG_PASSWORD, visitor);
      expect(locking.body.data.code).toBe('ACCOUNT_LOCKED');
      await expect
        .poll(async () => (await rows('identity.user.lockout.triggered')).length, {
          timeout: 15_000,
        })
        .toBe(1);
      const [lockout] = await rows('identity.user.lockout.triggered');
      expect(lockout?.resourceType).toBe('user');
      expect(lockout?.resourceId).toBe(account.userId);
      expect(lockout?.userAgent).toBe(visitor.userAgent);
      expect(Date.parse(String(lockout?.after?.lockoutUntil))).toBeGreaterThan(Date.now());
    }
  });
});
