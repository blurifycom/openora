import { inArray, and, sql, asc } from 'drizzle-orm';
import type { User, Uuid } from '@openora/core/contracts';
import { pageToOffset, auditOutbox, likePrefix } from '@openora/core/server';
import type { MyRgHistoryFilters } from '../../contract/index.js';
import { auditLog } from '../../schema/index.js';
import { OutboxEntrySchema } from '../outbox/outbox-entry.js';
import type { AuditDeps } from '../shared/deps.js';
import { chainCount, chainPage, toDto } from './chain-page.js';
import {
  RG_LIMIT_ACTION_PREFIX,
  notConfirmedRaise,
  toMyRgHistoryEntry,
  isConfirmedRaise,
  type RgHistoryRow,
} from './to-my-rg-history-entry.js';

export async function listMyRgHistory(
  deps: AuditDeps,
  userId: User['id'],
  filters: MyRgHistoryFilters,
) {
  const { page, limit } = filters;
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    return { items: [], total: 0, page, limit };
  }
  const scope = {
    resourceType: 'player',
    resourceId: playerId,
    actionPrefix: RG_LIMIT_ACTION_PREFIX,
    sortOrder: filters.sortOrder,
  };
  const queued = await queuedRgHistory(deps, playerId);
  const offset = pageToOffset(page, limit);
  const newestFirst = (filters.sortOrder ?? 'desc') === 'desc';
  return deps.auditDrizzle.db.transaction(
    async (tx) => {
      const chainedIds = new Set(
        queued.length === 0
          ? []
          : (
              await tx
                .select({ eventId: auditLog.eventId })
                .from(auditLog)
                .where(
                  inArray(
                    auditLog.eventId,
                    queued.map(({ eventId }) => eventId),
                  ),
                )
            ).map(({ eventId }) => eventId),
      );
      const pending = queued
        .filter(({ eventId }) => !chainedIds.has(eventId))
        .map(({ row }) => row);
      const chained = await chainCount(tx, scope, notConfirmedRaise);
      const lead = newestFirst ? pending.reverse() : [];
      const tail = newestFirst ? [] : pending;
      const fromLead = lead.slice(offset, offset + limit);
      const room = limit - fromLead.length;
      const rows =
        room > 0
          ? (
              await chainPage(
                tx,
                scope,
                { offset: Math.max(0, offset - lead.length), limit: room },
                notConfirmedRaise,
              )
            ).map((row) => ({ ...toDto(row), id: row.eventId ?? row.id }))
          : [];
      const tailStart = Math.max(0, offset - lead.length - chained);
      const fromTail = tail.slice(tailStart, tailStart + room - rows.length);
      return {
        items: [...fromLead, ...rows, ...fromTail].map(toMyRgHistoryEntry),
        total: chained + pending.length,
        page,
        limit,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

async function queuedRgHistory(deps: AuditDeps, playerId: Uuid) {
  const rows = await deps.drizzle.db
    .select({ eventId: auditOutbox.eventId, entry: auditOutbox.entry })
    .from(auditOutbox)
    .where(
      and(
        sql`${auditOutbox.entry}->>'resourceType' = 'player'`,
        sql`${auditOutbox.entry}->>'resourceId' = ${playerId}`,
        sql`${auditOutbox.entry}->>'action' LIKE ${likePrefix(RG_LIMIT_ACTION_PREFIX)}`,
      ),
    )
    .orderBy(asc(auditOutbox.id));
  return rows.flatMap(({ eventId, entry }) => {
    const parsed = OutboxEntrySchema.safeParse(entry);
    if (!parsed.success) {
      return [];
    }
    const { action, actorType, after, createdAt } = parsed.data;
    if (isConfirmedRaise(action, after)) {
      return [];
    }
    const row: RgHistoryRow = { id: eventId, action, actorType, after, createdAt };
    return [{ eventId, row }];
  });
}
