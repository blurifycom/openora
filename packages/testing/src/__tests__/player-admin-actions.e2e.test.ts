import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { AUDIT_WRITER, IDENTITY_READER } from '@openora/core/contracts';
import { DRIZZLE } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { user } from '@openora/core/pam/schema/identity';
import {
  asAdmin,
  assignTag,
  bootE2e,
  closeE2e,
  flushAudit,
  newPlayer,
  newStaff,
  readJson,
  type E2e,
  type NamedAccount,
  type TestClient,
} from '../index.js';

type Fixture = E2e & {
  superAdmin: TestClient;
  author: NamedAccount;
  authorClient: TestClient;
  other: NamedAccount;
  otherClient: TestClient;
};

let fx: Fixture;

beforeAll(async () => {
  const booted = await bootE2e();
  try {
    const author = await newStaff(booted.app, 'note-author', 'admin', 'Nora Author');
    const other = await newStaff(booted.app, 'note-other', 'admin', 'Oscar Other');
    fx = {
      ...booted,
      superAdmin: await asAdmin(booted.app.app),
      author,
      authorClient: await asAdmin(booted.app.app, { email: author.email }),
      other,
      otherClient: await asAdmin(booted.app.app, { email: other.email }),
    };
  } catch (err) {
    await closeE2e(booted);
    throw err;
  }
}, 120_000);

afterAll(() => closeE2e(fx));

const db = () => fx.app.container.get(DRIZZLE).db;

async function auditRows(action: string, playerId: string) {
  await flushAudit(fx.app);
  return db()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.resourceId, playerId)));
}

async function listNotes(client: TestClient, playerId: string) {
  const res = await client.get(`/player/${playerId}/note`);
  expect(res.status).toBe(200);
  return (await readJson(res)).items as {
    id: string;
    content: string;
    actorName: string | null;
    editedAt: string | null;
  }[];
}

async function addNote(playerId: string, content = 'first finding') {
  const res = await fx.authorClient.post(`/player/${playerId}/note`, { content });
  expect(res.status).toBe(200);
  return (await readJson(res)) as { id: string; actorName: string | null };
}

describe('player notes: author, edit and delete', () => {
  it('names the author on create and list, and rejects a whitespace-only note', async () => {
    const { playerId } = await newPlayer(fx.app, 'note-player');
    const created = await addNote(playerId);
    expect(created.actorName).toBe('Nora Author');

    const [listed] = await listNotes(fx.authorClient, playerId);
    expect(listed).toMatchObject({ id: created.id, actorName: 'Nora Author', editedAt: null });

    const blank = await fx.authorClient.post(`/player/${playerId}/note`, { content: '   ' });
    expect(blank.status).toBe(400);
    expect(await listNotes(fx.authorClient, playerId)).toHaveLength(1);
  });

  it('lets the author edit and audits the old and the new text', async () => {
    const { playerId } = await newPlayer(fx.app, 'note-edit');
    const note = await addNote(playerId, 'old text');

    const res = await fx.authorClient.patch(`/player/${playerId}/note/${note.id}`, {
      content: '  new text  ',
    });
    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({ content: 'new text' });

    const [listed] = await listNotes(fx.authorClient, playerId);
    expect(listed).toMatchObject({ content: 'new text' });
    expect(listed?.editedAt).not.toBeNull();

    const rows = await auditRows('admin.player_note.updated', playerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: fx.author.userId,
      before: { noteId: note.id, content: 'old text' },
      after: { noteId: note.id, content: 'new text' },
    });
  });

  it('refuses an edit that is blank or changes nothing without writing an audit row', async () => {
    const { playerId } = await newPlayer(fx.app, 'note-noop');
    const note = await addNote(playerId, 'unchanged');
    const path = `/player/${playerId}/note/${note.id}`;

    expect((await fx.authorClient.patch(path, { content: '   ' })).status).toBe(400);
    expect((await fx.authorClient.patch(path, { content: 'unchanged' })).status).toBe(200);

    const [listed] = await listNotes(fx.authorClient, playerId);
    expect(listed?.editedAt).toBeNull();
    expect(await auditRows('admin.player_note.updated', playerId)).toHaveLength(0);
  });

  it("forbids another admin from editing or deleting someone else's note", async () => {
    const { playerId } = await newPlayer(fx.app, 'note-owner');
    const note = await addNote(playerId, 'mine');
    const path = `/player/${playerId}/note/${note.id}`;

    expect((await fx.otherClient.patch(path, { content: 'hijacked' })).status).toBe(403);
    expect((await fx.otherClient.del(path)).status).toBe(403);
    expect((await fx.superAdmin.del(path)).status).toBe(403);

    const [listed] = await listNotes(fx.authorClient, playerId);
    expect(listed).toMatchObject({ id: note.id, content: 'mine' });
    expect(await auditRows('admin.player_note.updated', playerId)).toHaveLength(0);
    expect(await auditRows('admin.player_note.deleted', playerId)).toHaveLength(0);
  });

  it("records a denial for each attempt on another admin's note", async () => {
    const { playerId } = await newPlayer(fx.app, 'note-denied');
    const note = await addNote(playerId);
    const path = `/player/${playerId}/note/${note.id}`;
    const denials = async (action: 'update' | 'delete') => {
      await flushAudit(fx.app);
      return db()
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.actorId, fx.other.userId),
            eq(auditLog.resourceId, `player-note:${action}`),
          ),
        );
    };
    const updatesBefore = (await denials('update')).length;
    const deletesBefore = (await denials('delete')).length;

    expect((await fx.otherClient.patch(path, { content: 'hijacked' })).status).toBe(403);
    expect((await fx.otherClient.del(path)).status).toBe(403);

    await expect.poll(async () => (await denials('update')).length).toBe(updatesBefore + 1);
    await expect.poll(async () => (await denials('delete')).length).toBe(deletesBefore + 1);
    expect((await denials('delete')).at(-1)).toMatchObject({
      resourceType: 'player-note',
      result: 'failure',
    });
  });

  it('refuses to edit or delete a note added by an agent proposal, even for its author', async () => {
    const { playerId } = await newPlayer(fx.app, 'note-proposal');
    const note = await addNote(playerId, 'from a proposal');
    await db().execute(
      sql`update player_note set proposal_id = ${randomUUID()} where id = ${note.id}`,
    );
    const path = `/player/${playerId}/note/${note.id}`;

    expect((await fx.authorClient.patch(path, { content: 'rewritten' })).status).toBe(403);
    expect((await fx.authorClient.del(path)).status).toBe(403);

    expect(await listNotes(fx.authorClient, playerId)).toMatchObject([
      { id: note.id, content: 'from a proposal', editedAt: null },
    ]);
    expect(await auditRows('admin.player_note.deleted', playerId)).toHaveLength(0);
  });

  it('keeps no note when its audit entry cannot be written', async () => {
    const { playerId } = await newPlayer(fx.app, 'note-atomic');
    const spy = vi
      .spyOn(fx.app.container.get(AUDIT_WRITER), 'recordInTransaction')
      .mockRejectedValueOnce(new Error('audit down'));

    const res = await fx.authorClient.post(`/player/${playerId}/note`, { content: 'lost' });
    spy.mockRestore();

    expect(res.status).toBe(500);
    expect(await listNotes(fx.authorClient, playerId)).toHaveLength(0);
  });

  it('answers with no author name when the lookup fails after the note is saved', async () => {
    const { playerId } = await newPlayer(fx.app, 'note-nameless');
    const spy = vi
      .spyOn(fx.app.container.get(IDENTITY_READER), 'getUserContacts')
      .mockRejectedValueOnce(new Error('identity down'));

    const created = await addNote(playerId, 'kept');
    spy.mockRestore();

    expect(created.actorName).toBeNull();
    expect(await listNotes(fx.authorClient, playerId)).toHaveLength(1);
    expect(await auditRows('admin.player_note.created', playerId)).toHaveLength(1);
  });

  it('soft-deletes for the author once, audits the removed text and hides the note', async () => {
    const { playerId } = await newPlayer(fx.app, 'note-delete');
    const note = await addNote(playerId, 'to be removed');
    const path = `/player/${playerId}/note/${note.id}`;

    const [first, second] = await Promise.all([
      fx.authorClient.del(path),
      fx.authorClient.del(path),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 404]);

    expect(await listNotes(fx.authorClient, playerId)).toHaveLength(0);
    expect((await fx.authorClient.patch(path, { content: 'zombie' })).status).toBe(404);

    const rows = await auditRows('admin.player_note.deleted', playerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: fx.author.userId,
      before: { noteId: note.id, content: 'to be removed' },
    });
  });

  it("does not reach a note through another player's path", async () => {
    const { playerId } = await newPlayer(fx.app, 'note-scope');
    const { playerId: otherPlayerId } = await newPlayer(fx.app, 'note-scope-other');
    const note = await addNote(playerId);

    const res = await fx.authorClient.del(`/player/${otherPlayerId}/note/${note.id}`);
    expect(res.status).toBe(404);
    expect(await listNotes(fx.authorClient, playerId)).toHaveLength(1);
  });
});

describe('player tags: removed assignments in the listing', () => {
  it('lists removed assignments only on request, active ones first, with who removed them', async () => {
    const { playerId } = await newPlayer(fx.app, 'tag-history');
    await assignTag(fx.superAdmin, playerId, 'high_roller', 'manual high roller');
    const removal = await fx.superAdmin.request(`/player/${playerId}/player-tag/high_roller`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ removalActor: 'manual', removalReason: 'cleanup done' }),
    });
    expect(removal.status, await removal.clone().text()).toBe(200);
    await assignTag(fx.superAdmin, playerId, 'bonus_abuser', 'manual bonus abuser');

    const active = await readJson(await fx.superAdmin.get(`/player/${playerId}/player-tag`));
    expect(active.items.map((row: { tag: { key: string } }) => row.tag.key)).toEqual([
      'bonus_abuser',
    ]);

    const all = await readJson(
      await fx.superAdmin.get(`/player/${playerId}/player-tag?includeRemoved=true`),
    );
    expect(all.items.map((row: { tag: { key: string } }) => row.tag.key)).toEqual([
      'bonus_abuser',
      'high_roller',
    ]);
    expect(all.items[1]).toMatchObject({
      removedAt: expect.any(String),
      removalActorUserId: expect.any(String),
      assignReason: 'manual high roller',
    });
  });
});

describe('wallet transaction history: who reviewed a manual adjustment', () => {
  it('returns the admin name next to the id, resolved in one response', async () => {
    const { userId } = await newPlayer(fx.app, 'wallet-admin');
    const [admin] = await db()
      .select({ id: user.id, name: user.name, email: user.email })
      .from(user)
      .where(eq(user.email, 'admin@oss.dev'));

    const adjusted = await fx.superAdmin.post('/wallet/manual-adjustments', {
      userId,
      direction: 'credit',
      currency: 'USD',
      amount: '10',
      reason: 'goodwill',
      idempotencyKey: randomUUID(),
    });
    expect(adjusted.status).toBe(200);

    const history = await readJson(await fx.superAdmin.get(`/wallet/transactions/${userId}`));
    const adjustment = history.items.find((row: { type: string }) => row.type === 'manual_credit');
    expect(adjustment).toMatchObject({
      reviewedBy: admin?.id,
      reviewedByName: admin?.name || admin?.email,
    });
  });
});
