import { sql } from 'drizzle-orm';
import { index, pgTable, uuid, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const playerNote = pgTable(
  'player_note',
  {
    id: uuid().primaryKey().defaultRandom(),
    playerId: uuid().notNull(),
    actorId: uuid().notNull(),
    content: text().notNull(),
    proposalId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp({ withTimezone: true }),
    deletedAt: timestamp({ withTimezone: true }),
    deletedBy: uuid(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('player_note_player_id_created_at_idx')
      .on(t.playerId, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    uniqueIndex('player_note_proposal_id_idx')
      .on(t.proposalId)
      .where(sql`${t.proposalId} IS NOT NULL`),
  ],
);
