import { oc } from '@orpc/contract';
import { UuidSchema, TimestampSchema } from '@openora/core/contracts';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';
import z from 'zod';
import { PLAYER_NOTE_CONTENT_MAX_LENGTH } from './player-note-content.js';

export * from './agent-tools.js';
export { PLAYER_NOTE_CONTENT_MAX_LENGTH } from './player-note-content.js';

export const PLAYER_NOTE_SORT_BY_VALUES = ['createdAt', 'updatedAt'] as const;
export const PlayerNoteSortBySchema = z.enum(PLAYER_NOTE_SORT_BY_VALUES).default('createdAt');
export type PlayerNoteSortBy = z.infer<typeof PlayerNoteSortBySchema>;

export const PlayerNoteSchema = z.object({
  id: UuidSchema,
  playerId: UuidSchema,
  actorId: UuidSchema,
  actorName: z.string().nullable(),
  content: z.string(),
  createdAt: TimestampSchema,
  editedAt: TimestampSchema.nullable(),
  updatedAt: TimestampSchema,
});

const PlayerNoteContentSchema = z.string().trim().min(1).max(PLAYER_NOTE_CONTENT_MAX_LENGTH);

export const CreatePlayerNoteInputSchema = z.object({
  playerId: UuidSchema,
  content: PlayerNoteContentSchema,
});

export const UpdatePlayerNoteInputSchema = z.object({
  playerId: UuidSchema,
  noteId: UuidSchema,
  content: PlayerNoteContentSchema,
});

export const DeletePlayerNoteInputSchema = z.object({
  playerId: UuidSchema,
  noteId: UuidSchema,
});

export type PlayerNoteItem = z.infer<typeof PlayerNoteSchema>;
export type CreatePlayerNoteInput = z.infer<typeof CreatePlayerNoteInputSchema>;
export type UpdatePlayerNoteInput = z.infer<typeof UpdatePlayerNoteInputSchema>;
export type DeletePlayerNoteInput = z.infer<typeof DeletePlayerNoteInputSchema>;

export const playerNoteContract = {
  list: oc
    .route({ method: 'GET', path: '/player/{playerId}/note' })
    .input(
      PageQuerySchema.extend({
        playerId: UuidSchema,
        sortBy: PlayerNoteSortBySchema.optional(),
        sortOrder: SortOrderSchema.default('desc').optional(),
      }),
    )
    .output(paginated(PlayerNoteSchema)),

  create: oc
    .route({ method: 'POST', path: '/player/{playerId}/note' })
    .input(CreatePlayerNoteInputSchema)
    .output(PlayerNoteSchema),

  update: oc
    .route({ method: 'PATCH', path: '/player/{playerId}/note/{noteId}' })
    .input(UpdatePlayerNoteInputSchema)
    .output(PlayerNoteSchema),

  delete: oc
    .route({ method: 'DELETE', path: '/player/{playerId}/note/{noteId}' })
    .input(DeletePlayerNoteInputSchema)
    .output(z.object({ id: UuidSchema })),
};
