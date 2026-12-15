import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import {
  bootE2e,
  capturedEmailsFor,
  closeE2e,
  newPlayer,
  readJson,
  waitForEmail,
  type E2e,
} from '../index.js';
import { mailSentToAddress, mailSentToUser, resetMail } from './support/test-mail-plugin.js';

const CHANGE_REQUEST_PATH = '/identity/email/change/request';
const CODE_MAIL_SUBJECT = 'Confirm your new email address';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-mail-dispatch',
        path: fileURLToPath(new URL('./support/test-mail-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterEach(() => {
  resetMail();
});

afterAll(async () => {
  await closeE2e(e2e);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

async function playerWithCode(prefix: string, antiPhishingCode: string, language: string) {
  const player = await newPlayer(e2e.app, prefix);
  await db().update(user).set({ antiPhishingCode, language }).where(eq(user.id, player.userId));
  const [row] = await db()
    .select({ username: user.username })
    .from(user)
    .where(eq(user.id, player.userId));
  if (!row) {
    throw new Error('seeded player vanished');
  }
  return { ...player, username: row.username };
}

const isCodeMail = (mail: { subject: string }) => mail.subject === CODE_MAIL_SUBJECT;

describe('the change-email code mail', () => {
  it('goes to the requested new address with the requester code, name and language', async () => {
    const requester = await playerWithCode('change-mail', 'Kp2-Falcon', 'de');
    const newEmail = `fresh-${randomUUID()}@e2e.test`;

    const res = await requester.client.post(CHANGE_REQUEST_PATH, {
      newEmail,
      currentPassword: 'password1234',
    });
    expect(res.status).toBe(200);

    const delivered = await waitForEmail(newEmail, isCodeMail);
    expect(delivered.text).toContain('Your anti-phishing code: Kp2-Falcon');
    expect(delivered.text).toContain(`New email: ${newEmail}`);
    expect(mailSentToAddress('emailChangeConfirmation')).toMatchObject([
      {
        email: newEmail,
        antiPhishingCode: 'Kp2-Falcon',
        recipientName: requester.username,
        locale: 'de',
      },
    ]);
    expect(mailSentToUser('emailChangeConfirmation')).toEqual([]);
    expect(capturedEmailsFor(requester.email).filter(isCodeMail)).toEqual([]);
  });

  it('answers a request for an address another account owns like a free one, with no code mail to or from that account', async () => {
    const requester = await playerWithCode('change-mail-req', 'Kp2-Falcon', 'de');
    const owner = await playerWithCode('change-mail-own', 'Zz9-Owner', 'fr');
    const free = await requester.client.post(CHANGE_REQUEST_PATH, {
      newEmail: `fresh-${randomUUID()}@e2e.test`,
      currentPassword: 'password1234',
    });
    resetMail();

    const taken = await requester.client.post(CHANGE_REQUEST_PATH, {
      newEmail: owner.email,
      currentPassword: 'password1234',
    });

    expect(taken.status).toBe(free.status);
    expect(await readJson(taken)).toEqual(await readJson(free));
    expect(mailSentToUser('emailChangeConfirmation')).toEqual([]);
    const sentinelEmail = `sentinel-${randomUUID()}@e2e.test`;
    await requester.client.post(CHANGE_REQUEST_PATH, {
      newEmail: sentinelEmail,
      currentPassword: 'password1234',
    });
    await waitForEmail(sentinelEmail, isCodeMail);
    expect(mailSentToAddress('emailChangeConfirmation')).toMatchObject([
      { email: sentinelEmail, antiPhishingCode: 'Kp2-Falcon' },
    ]);
    expect(capturedEmailsFor(owner.email).filter(isCodeMail)).toEqual([]);
    expect(
      capturedEmailsFor(sentinelEmail)
        .map(({ text }) => text)
        .join(),
    ).not.toContain('Zz9-Owner');
    expect(capturedEmailsFor(requester.email).filter(isCodeMail)).toEqual([]);
  });

  it('shows the code the player has at the moment of each request', async () => {
    const requester = await playerWithCode('change-mail-later', 'Kp2-Falcon', 'en');
    const firstEmail = `fresh-${randomUUID()}@e2e.test`;
    await requester.client.post(CHANGE_REQUEST_PATH, {
      newEmail: firstEmail,
      currentPassword: 'password1234',
    });
    expect((await waitForEmail(firstEmail, isCodeMail)).text).toContain(
      'Your anti-phishing code: Kp2-Falcon',
    );

    await db()
      .update(user)
      .set({ antiPhishingCode: 'Nu7-Heron' })
      .where(eq(user.id, requester.userId));
    const secondEmail = `fresh-${randomUUID()}@e2e.test`;
    await requester.client.post(CHANGE_REQUEST_PATH, {
      newEmail: secondEmail,
      currentPassword: 'password1234',
    });

    const second = await waitForEmail(secondEmail, isCodeMail);
    expect(second.text).toContain('Your anti-phishing code: Nu7-Heron');
    expect(second.text).not.toContain('Kp2-Falcon');
  });

  it('gives two players asking at the same moment only their own code', async () => {
    const first = await playerWithCode('change-mail-first', 'Aa1-First', 'en');
    const second = await playerWithCode('change-mail-second', 'Bb2-Second', 'en');
    const firstEmail = `fresh-${randomUUID()}@e2e.test`;
    const secondEmail = `fresh-${randomUUID()}@e2e.test`;

    const [firstRes, secondRes] = await Promise.all([
      first.client.post(CHANGE_REQUEST_PATH, {
        newEmail: firstEmail,
        currentPassword: 'password1234',
      }),
      second.client.post(CHANGE_REQUEST_PATH, {
        newEmail: secondEmail,
        currentPassword: 'password1234',
      }),
    ]);
    expect(firstRes.status).toBe(200);
    expect(secondRes.status).toBe(200);

    const toFirst = await waitForEmail(firstEmail, isCodeMail);
    const toSecond = await waitForEmail(secondEmail, isCodeMail);
    expect(toFirst.text).toContain('Aa1-First');
    expect(toFirst.text).not.toContain('Bb2-Second');
    expect(toSecond.text).toContain('Bb2-Second');
    expect(toSecond.text).not.toContain('Aa1-First');
  });

  it('puts the code of the account on the password reset mail', async () => {
    const requester = await playerWithCode('reset-mail', 'Kp2-Falcon', 'en');

    const res = await requester.client.post('/identity/password/forgot', {
      email: requester.email,
    });
    expect(res.status).toBe(200);

    const mail = await waitForEmail(requester.email, (candidate) =>
      /password/i.test(candidate.subject),
    );
    expect(mail.text).toContain('Your anti-phishing code: Kp2-Falcon');
  });
});
