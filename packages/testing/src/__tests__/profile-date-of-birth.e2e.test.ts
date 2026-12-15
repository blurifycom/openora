import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootE2e, closeE2e, newPlayer, readJson, type E2e } from '../index.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(e2e);
});

describe('date of birth on the profile', () => {
  it('refuses a date of birth that makes the player underage and keeps the date unset', async () => {
    const { client } = await newPlayer(e2e.app, 'profile-dob-minor');

    const refused = await client.patch('/profile', { dateOfBirth: '2015-06-01' });
    expect(refused.status).toBe(400);
    expect((await readJson(refused)).data?.reason).toBe('underage');

    expect((await readJson(await client.get('/profile'))).dateOfBirth).toBeNull();
  });
});
