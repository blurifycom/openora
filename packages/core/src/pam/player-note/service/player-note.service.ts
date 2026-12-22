import {
  createDomainError,
  createLogger,
  DrizzleService,
  type DrizzleTx,
  makeNotFoundError,
  makeOwnershipError,
  pageToOffset,
  serializeRow,
} from '@openora/core/server';
import { and, asc, count, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import {
  userDisplayNamesOf,
  type AuditWritePort,
  type ClientMeta,
  type IdentityReader,
  type Player,
  type User,
  type PaginationOptions,
  type Uuid,
} from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { playerNote } from '../schema/index.js';
import type {
  CreatePlayerNoteInput,
  DeletePlayerNoteInput,
  PlayerNoteItem,
  PlayerNoteSortBy,
  UpdatePlayerNoteInput,
} from '../contract/index.js';

const DATE_FIELDS = ['createdAt', 'editedAt', 'updatedAt'] as const;

export const PlayerNotFoundError = makeNotFoundError('Player');
const PlayerNoteNotFoundError = makeNotFoundError('Player note', 'NOT_FOUND');
export const PlayerNoteOwnershipError = makeOwnershipError('PlayerNote', 'FORBIDDEN');
const PlayerNoteImmutableError = createDomainError<[]>(
  { name: 'PlayerNoteImmutableError', code: 'FORBIDDEN' },
  () => 'A note added by an approved agent proposal cannot be edited or deleted',
);

const logger = createLogger('pam-player-note');

type NoteRow = typeof playerNote.$inferSelect;

function toItem(
  { proposalId: _proposalId, deletedAt: _deletedAt, deletedBy: _deletedBy, ...note }: NoteRow,
  actorName: string | null,
): PlayerNoteItem {
  return { ...serializeRow(note, { dateFields: DATE_FIELDS }), actorName };
}

type PlayerNoteServiceDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  identity: IdentityReader;
};

async function toItems(deps: PlayerNoteServiceDeps, rows: NoteRow[]): Promise<PlayerNoteItem[]> {
  const names = await userDisplayNamesOf(
    deps.identity,
    rows.map((row) => row.actorId),
  );
  return rows.map((row) => toItem(row, names.get(row.actorId) ?? null));
}

async function toCommittedItem(deps: PlayerNoteServiceDeps, row: NoteRow): Promise<PlayerNoteItem> {
  try {
    const [item] = await toItems(deps, [row]);
    return item;
  } catch (err) {
    logger.warn({ err, noteId: row.id }, 'note author name lookup failed');
    return toItem(row, null);
  }
}

async function list(
  deps: PlayerNoteServiceDeps,
  {
    playerId,
    page,
    limit,
    sortBy,
    sortOrder,
  }: PaginationOptions<{ playerId: Player['id'] }, PlayerNoteSortBy>,
) {
  const where = and(eq(playerNote.playerId, playerId), isNull(playerNote.deletedAt));
  const db = deps.drizzle.db;
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const col = sortBy === 'updatedAt' ? playerNote.updatedAt : playerNote.createdAt;
  const [rows, [{ n }]] = await Promise.all([
    db
      .select()
      .from(playerNote)
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db.select({ n: count() }).from(playerNote).where(where),
  ]);
  return { items: await toItems(deps, rows), total: Number(n), page, limit };
}

async function create(
  deps: PlayerNoteServiceDeps,
  input: CreatePlayerNoteInput,
  actorId: User['id'],
  meta: ClientMeta,
) {
  const created = await deps.drizzle.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(playerNote)
      .values({ ...input, actorId })
      .returning();
    await deps.audit.recordInTransaction(tx, {
      actorId,
      actorType: 'admin',
      action: 'admin.player_note.created',
      resourceType: 'player',
      resourceId: input.playerId,
      after: { noteId: row.id, content: row.content },
      ...meta,
    });
    return row;
  });
  return toCommittedItem(deps, created);
}

async function update(
  deps: PlayerNoteServiceDeps,
  input: UpdatePlayerNoteInput,
  actorId: User['id'],
  meta: ClientMeta,
) {
  const saved = await deps.drizzle.db.transaction(async (tx) => {
    const current = await lockOwnedNote(tx, input, actorId);
    if (current.content === input.content) {
      return current;
    }
    const [updated] = await tx
      .update(playerNote)
      .set({ content: input.content, editedAt: new Date() })
      .where(eq(playerNote.id, current.id))
      .returning();
    await deps.audit.recordInTransaction(tx, {
      actorId,
      actorType: 'admin',
      action: 'admin.player_note.updated',
      resourceType: 'player',
      resourceId: input.playerId,
      before: { noteId: current.id, content: current.content },
      after: { noteId: current.id, content: updated.content },
      ...meta,
    });
    return updated;
  });
  return toCommittedItem(deps, saved);
}

async function remove(
  deps: PlayerNoteServiceDeps,
  input: DeletePlayerNoteInput,
  actorId: User['id'],
  meta: ClientMeta,
) {
  return deps.drizzle.db.transaction(async (tx) => {
    const current = await lockOwnedNote(tx, input, actorId);
    await tx
      .update(playerNote)
      .set({ deletedAt: new Date(), deletedBy: actorId })
      .where(eq(playerNote.id, current.id));
    await deps.audit.recordInTransaction(tx, {
      actorId,
      actorType: 'admin',
      action: 'admin.player_note.deleted',
      resourceType: 'player',
      resourceId: input.playerId,
      before: { noteId: current.id, content: current.content },
      ...meta,
    });
    return { id: current.id };
  });
}

async function lockOwnedNote(
  tx: DrizzleTx,
  { playerId, noteId }: { playerId: Player['id']; noteId: Uuid },
  actorId: User['id'],
): Promise<NoteRow> {
  const [note] = await tx
    .select()
    .from(playerNote)
    .where(
      and(
        eq(playerNote.id, noteId),
        eq(playerNote.playerId, playerId),
        isNull(playerNote.deletedAt),
      ),
    )
    .for('update')
    .limit(1);
  if (!note) {
    throw new PlayerNoteNotFoundError(noteId);
  }
  if (note.actorId !== actorId) {
    throw new PlayerNoteOwnershipError();
  }
  if (note.proposalId !== null) {
    throw new PlayerNoteImmutableError();
  }
  return note;
}

async function playerExists(deps: PlayerNoteServiceDeps, playerId: Player['id']) {
  const [found] = await deps.drizzle.db
    .select({ id: player.id })
    .from(player)
    .where(eq(player.id, playerId))
    .limit(1);
  return found !== undefined;
}

async function createForProposal(
  deps: PlayerNoteServiceDeps,
  {
    playerId,
    content,
    actorId,
    proposalId,
  }: {
    playerId: Player['id'];
    content: string;
    actorId: User['id'];
    proposalId: Uuid;
  },
) {
  return deps.drizzle.db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: player.id })
      .from(player)
      .where(eq(player.id, playerId))
      .limit(1);
    if (!target) {
      throw new PlayerNotFoundError(playerId);
    }
    const [created] = await tx
      .insert(playerNote)
      .values({ playerId, actorId, content, proposalId })
      .onConflictDoNothing({
        target: playerNote.proposalId,
        where: isNotNull(playerNote.proposalId),
      })
      .returning();
    if (!created) {
      return { status: 'already_created' as const };
    }
    await deps.audit.recordInTransaction(tx, {
      actorId,
      actorType: 'admin',
      action: 'admin.player_note.created',
      resourceType: 'player',
      resourceId: playerId,
      after: { noteId: created.id, content: created.content, proposalId },
    });
    return { status: 'created' as const, note: toItem(created, null) };
  });
}

export function createPlayerNoteService(deps: PlayerNoteServiceDeps) {
  return {
    list: (input: PaginationOptions<{ playerId: Player['id'] }, PlayerNoteSortBy>) =>
      list(deps, input),
    create: (input: CreatePlayerNoteInput, actorId: User['id'], meta: ClientMeta) =>
      create(deps, input, actorId, meta),
    update: (input: UpdatePlayerNoteInput, actorId: User['id'], meta: ClientMeta) =>
      update(deps, input, actorId, meta),
    remove: (input: DeletePlayerNoteInput, actorId: User['id'], meta: ClientMeta) =>
      remove(deps, input, actorId, meta),
    playerExists: (playerId: Player['id']) => playerExists(deps, playerId),
    createForProposal: (input: {
      playerId: Player['id'];
      content: string;
      actorId: User['id'];
      proposalId: Uuid;
    }) => createForProposal(deps, input),
  };
}

export type PlayerNoteService = ReturnType<typeof createPlayerNoteService>;
