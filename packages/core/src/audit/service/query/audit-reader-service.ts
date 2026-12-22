import { sql, and, or, asc, eq, ne } from 'drizzle-orm';
import type { AuditEmailChange, AuditReader, AuditSubject } from '@openora/core/contracts';
import {
  auditOutbox,
  type DrizzleService,
  type DrizzleDb,
  type DrizzleTx,
} from '@openora/core/server';
import { auditLog } from '../../schema/index.js';

const EMAIL_CHANGED = 'identity.email.changed';

type Change = Omit<AuditEmailChange, 'queued'> & { eventId: string | null };

const queuedField = (key: 'action' | 'resourceType' | 'resourceId') =>
  sql`${auditOutbox.entry}->>${sql.raw(`'${key}'`)}`;

const QUEUED_CHANGE = {
  eventId: auditOutbox.eventId,
  before: sql<Record<string, unknown> | null>`${auditOutbox.entry}->'before'`,
  after: sql<Record<string, unknown> | null>`${auditOutbox.entry}->'after'`,
  at: sql`(${auditOutbox.entry}->>'createdAt')::timestamptz`.mapWith(auditLog.createdAt),
};

const CHAINED_CHANGE = {
  eventId: auditLog.eventId,
  before: auditLog.before,
  after: auditLog.after,
  at: auditLog.createdAt,
};

type AuditReaderServiceDeps = {
  drizzle: DrizzleService;
  auditDrizzle: DrizzleService;
};

function emailChanges(
  deps: AuditReaderServiceDeps,
  { playerId, userId }: AuditSubject,
  tx?: unknown,
) {
  return read(
    deps,
    tx,
    (db) =>
      db
        .select(QUEUED_CHANGE)
        .from(auditOutbox)
        .where(
          and(
            sql`${queuedField('action')} = ${EMAIL_CHANGED}`,
            or(
              sql`${queuedField('resourceType')} = 'player' AND ${queuedField('resourceId')} = ${playerId}`,
              sql`${queuedField('resourceType')} = 'user' AND ${queuedField('resourceId')} = ${userId}`,
            ),
          ),
        )
        .orderBy(asc(auditOutbox.id)),
    (db) =>
      db
        .select(CHAINED_CHANGE)
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, EMAIL_CHANGED),
            or(
              and(eq(auditLog.resourceType, 'player'), eq(auditLog.resourceId, playerId)),
              and(eq(auditLog.resourceType, 'user'), eq(auditLog.resourceId, userId)),
            ),
          ),
        )
        .orderBy(asc(auditLog.seq)),
  );
}

function othersEmailChanges(
  deps: AuditReaderServiceDeps,
  { email, playerId, userId }: AuditSubject & { email: string },
  tx?: unknown,
) {
  return read(
    deps,
    tx,
    (db) =>
      db
        .select(QUEUED_CHANGE)
        .from(auditOutbox)
        .where(
          and(
            sql`${queuedField('action')} = ${EMAIL_CHANGED}`,
            or(
              sql`lower(${auditOutbox.entry}->'before'->>'email') = lower(${email})`,
              sql`lower(${auditOutbox.entry}->'after'->>'email') = lower(${email})`,
            ),
            sql`(${queuedField('resourceType')} <> 'player' OR ${queuedField('resourceId')} <> ${playerId})`,
            sql`(${queuedField('resourceType')} <> 'user' OR ${queuedField('resourceId')} <> ${userId})`,
          ),
        ),
    (db) =>
      db
        .select(CHAINED_CHANGE)
        .from(auditLog)
        .where(
          and(
            sql`${auditLog.action} = ${sql.raw(`'${EMAIL_CHANGED}'`)}`,
            or(
              sql`lower(${auditLog.before}->>'email') = lower(${email})`,
              sql`lower(${auditLog.after}->>'email') = lower(${email})`,
            ),
            or(ne(auditLog.resourceType, 'player'), ne(auditLog.resourceId, playerId)),
            or(ne(auditLog.resourceType, 'user'), ne(auditLog.resourceId, userId)),
          ),
        ),
  );
}

async function read(
  deps: AuditReaderServiceDeps,
  tx: unknown,
  queued: (db: DrizzleDb | DrizzleTx) => Promise<Change[]>,
  chained: (db: DrizzleDb | DrizzleTx) => Promise<Change[]>,
): Promise<AuditEmailChange[]> {
  const main = (tx as DrizzleTx | undefined) ?? deps.drizzle.db;
  const pending = await queued(main);
  const logged = await chained(deps.auditDrizzle === deps.drizzle ? main : deps.auditDrizzle.db);
  const loggedIds = new Set(logged.map(({ eventId }) => eventId));
  const entry =
    (queued: boolean) =>
    ({ before, after, at }: Change): AuditEmailChange => ({ before, after, at, queued });
  return [
    ...logged.map(entry(false)),
    ...pending.filter(({ eventId }) => !loggedIds.has(eventId)).map(entry(true)),
  ];
}

export function createAuditReaderService(deps: AuditReaderServiceDeps) {
  return {
    emailChanges: (input: AuditSubject, tx?: unknown) => emailChanges(deps, input, tx),
    othersEmailChanges: (input: AuditSubject & { email: string }, tx?: unknown) =>
      othersEmailChanges(deps, input, tx),
  } satisfies AuditReader;
}

export type AuditReaderService = ReturnType<typeof createAuditReaderService>;
