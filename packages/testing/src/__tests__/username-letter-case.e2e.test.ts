import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { user } from '@openora/core/pam/schema/identity';
import { DRIZZLE } from '@openora/core/server';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  readJson,
  registerPlayer,
  submitRegistration,
  type E2e,
} from '../index.js';

let e2e: E2e;

const mixedCaseName = () => `AleLep_${randomUUID().replaceAll('-', '').slice(0, 10)}`;
const emailFor = (name: string) => `${name.toLowerCase()}@e2e.test`;

beforeAll(async () => {
  e2e = await bootE2e();
}, 180_000);

afterAll(async () => {
  await closeE2e(e2e);
});

it('keeps the letter case a player registers with', async () => {
  const username = mixedCaseName();
  const userId = await registerPlayer(e2e.app, { email: emailFor(username), username });

  const [row] = await e2e.app.container
    .get(DRIZZLE)
    .db.select({ username: user.username, name: user.name })
    .from(user)
    .where(eq(user.id, userId));
  expect(row).toEqual({ username, name: username });

  const client = await asPlayer(e2e.app.app, { email: emailFor(username) });
  const profile = await client.get('/profile');
  expect(await readJson(profile)).toMatchObject({ username });
});

it('treats a name that differs only in letter case as taken', async () => {
  const username = mixedCaseName();
  await registerPlayer(e2e.app, { email: emailFor(username), username });

  const variant = username.toLowerCase();
  const availability = await e2e.app.app.request(
    `/identity/username-available?username=${variant}`,
  );
  expect(await readJson(availability)).toEqual({ available: false });

  const res = await submitRegistration(e2e.app, {
    email: `other-${emailFor(username)}`,
    username: variant,
  });
  expect(res.status).toBe(409);
});

it('sorts the staff player list by name without regard to letter case', async () => {
  const stem = `s${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  for (const username of [`${stem}Zed`, `${stem}adam`, `${stem}Bob`]) {
    await registerPlayer(e2e.app, { email: emailFor(username), username });
  }

  const admin = await asAdmin(e2e.app.app);
  const res = await admin.get(`/players?search=${stem}&sortBy=username&sortOrder=asc`);
  const { items } = (await readJson(res)) as { items: { username: string }[] };

  expect(items.map((item) => item.username)).toEqual([`${stem}adam`, `${stem}Bob`, `${stem}Zed`]);
});
