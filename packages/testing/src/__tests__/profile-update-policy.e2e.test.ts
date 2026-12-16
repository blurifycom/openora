import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { player } from '@openora/core/pam/schema/profile';
import {
  bootE2e,
  closeE2e,
  flushAudit,
  readJson,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
} from '../index.js';
import { profileUpdatePolicyState } from '../test-profile-update-policy-plugin.js';

const PROFILE_UPDATED = 'player.profile.updated';

const policyPlugin = {
  id: 'testing-profile-update-policy',
  path: fileURLToPath(new URL('../test-profile-update-policy-plugin.ts', import.meta.url)),
};

async function newPlayer(e2e: E2e) {
  return registerAndMaterializePlayer(e2e.app, { email: `profile-${randomUUID()}@e2e.test` });
}

const profileRow = async (e2e: E2e, userId: string) => {
  const [row] = await e2e.app.container
    .get(DRIZZLE)
    .db.select()
    .from(player)
    .where(eq(player.userId, userId));
  if (!row) {
    throw new Error('player row is missing');
  }
  return row;
};

const profileAuditRows = async (e2e: E2e, playerId: string) => {
  await flushAudit(e2e.app);
  const rows = await e2e.app.container
    .get(DRIZZLE)
    .db.select()
    .from(auditLog)
    .where(eq(auditLog.resourceId, playerId));
  return rows.filter((row) => row.action === PROFILE_UPDATED);
};

describe('a profile update when no update policy is bound', () => {
  let e2e: E2e;

  beforeAll(async () => {
    e2e = await bootE2e();
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('writes the update and audits it', async () => {
    const { client, userId, playerId } = await newPlayer(e2e);

    const res = await client.patch('/profile', { allowFriendRequests: false, firstName: 'Ada' });

    expect(res.status).toBe(200);
    expect(await profileRow(e2e, userId)).toMatchObject({
      allowFriendRequests: false,
      firstName: 'Ada',
    });
    expect(await profileAuditRows(e2e, playerId)).toHaveLength(1);
  });

  describe('date of birth on the profile', () => {
    it('refuses a date of birth that makes the player underage and keeps the date unset', async () => {
      const { client } = await newPlayer(e2e);

      const refused = await client.patch('/profile', { dateOfBirth: '2015-06-01' });
      expect(refused.status).toBe(400);
      expect((await readJson(refused)).data?.reason).toBe('underage');

      expect((await readJson(await client.get('/profile'))).dateOfBirth).toBeNull();
    });
  });
});

describe('a profile update when an update policy is bound', () => {
  let e2e: E2e;
  const state = profileUpdatePolicyState;

  beforeAll(async () => {
    e2e = await bootE2e({ plugins: [...(await loadExtensions()), policyPlugin] });
  });

  beforeEach(() => {
    state.reset();
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('refuses a change the policy rejects, writes nothing and audits nothing', async () => {
    const { client, userId, playerId } = await newPlayer(e2e);
    expect((await client.patch('/profile', { allowFriendRequests: false })).status).toBe(200);
    const before = await profileRow(e2e, userId);
    state.decide = async (_tx, { changes }) =>
      changes.allowFriendRequests === true
        ? { allowed: false, reason: 'privacy_mode_active' }
        : { allowed: true };

    const res = await client.patch('/profile', { allowFriendRequests: true, firstName: 'Ada' });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'CONFLICT',
      data: { reason: 'privacy_mode_active' },
    });
    expect(await profileRow(e2e, userId)).toEqual(before);
    expect(await profileAuditRows(e2e, playerId)).toHaveLength(1);
  });

  it('writes and audits a change the policy allows', async () => {
    const { client, userId, playerId } = await newPlayer(e2e);
    state.decide = async () => ({ allowed: true });

    const res = await client.patch('/profile', { firstName: 'Grace' });

    expect(res.status).toBe(200);
    expect((await profileRow(e2e, userId)).firstName).toBe('Grace');
    expect(await profileAuditRows(e2e, playerId)).toHaveLength(1);
  });

  it('hands the policy only the changed fields', async () => {
    const { client, userId } = await newPlayer(e2e);
    const current = await profileRow(e2e, userId);

    const res = await client.patch('/profile', {
      allowFriendRequests: current.allowFriendRequests,
      lastName: 'Hopper',
    });

    expect(res.status).toBe(200);
    expect(state.calls).toEqual([{ userId, changes: { lastName: 'Hopper' } }]);
  });

  it('runs the policy inside the update transaction, on the locked row', async () => {
    const { client, userId } = await newPlayer(e2e);
    let seenInside: string | null | undefined;
    state.decide = async (tx, input) => {
      const [row] = await tx.select().from(player).where(eq(player.userId, input.userId));
      seenInside = row?.firstName;
      await tx
        .update(player)
        .set({ lastName: 'written-by-policy' })
        .where(eq(player.userId, userId));
      return { allowed: false, reason: 'refused_after_write' };
    };

    const res = await client.patch('/profile', { firstName: 'Ada' });

    expect(res.status).toBe(409);
    expect(seenInside).toBeNull();
    expect(await profileRow(e2e, userId)).toMatchObject({ firstName: null, lastName: null });
  });

  it('cannot add a field to what is written', async () => {
    const { client, userId } = await newPlayer(e2e);
    state.decide = async (_tx, { changes }) => {
      Reflect.set(changes, 'dateOfBirth', '1990-01-01');
      return { allowed: true };
    };

    const res = await client.patch('/profile', { firstName: 'Lin' });

    expect(res.status).toBe(200);
    const row = await profileRow(e2e, userId);
    expect(row.firstName).toBe('Lin');
    expect(row.dateOfBirth).toBeNull();
  });

  it('writes nothing when a refusal carries no reason', async () => {
    const { client, userId, playerId } = await newPlayer(e2e);
    const before = await profileRow(e2e, userId);
    const auditedBefore = (await profileAuditRows(e2e, playerId)).length;
    state.decide = async () => ({ allowed: false, reason: '' });

    const res = await client.patch('/profile', { firstName: 'Kay' });

    expect(res.ok).toBe(false);
    expect(await profileRow(e2e, userId)).toEqual(before);
    expect(await profileAuditRows(e2e, playerId)).toHaveLength(auditedBefore);
  });

  it('does not consult the policy for a username-only change', async () => {
    const { client } = await newPlayer(e2e);
    state.decide = async () => ({ allowed: false, reason: 'always_refused' });

    const res = await client.patch('/profile', { username: uniqueUsername('renamed') });

    expect(res.status).toBe(200);
    expect(state.calls).toEqual([]);
  });
});
