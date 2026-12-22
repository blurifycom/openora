import { DAY_MS } from '@openora/core/contracts';
import {
  type EventBus,
  makeNotFoundError,
  makeOwnershipError,
  createDomainError,
  assertOwnership,
  DrizzleService,
  findOneOrThrow,
  pageToOffset,
} from '@openora/core/server';
import { eq, and, isNull, asc, desc, count, lt } from 'drizzle-orm';
import type { PaginationOptions, User } from '@openora/core/contracts';
import { notification, type Notification } from '../schema/index.js';
import {
  CreateNotificationInputSchema,
  QueuedNotificationInputSchema,
  type CreateNotificationInput,
  type NotificationSortBy,
} from '../contract/index.js';

export const NotificationNotFoundError = makeNotFoundError('Notification');

export const NotificationOwnershipError = makeOwnershipError('Notification');

const NotificationInsertFailedError = createDomainError(
  'NotificationInsertFailedError',
  () => 'Notification insert did not return a row',
);

type NotificationsServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
};

async function getById(deps: NotificationsServiceDeps, id: string): Promise<Notification | null> {
  const [record] = await deps.drizzle.db.select().from(notification).where(eq(notification.id, id));
  return record ?? null;
}

async function create(
  deps: NotificationsServiceDeps,
  raw: CreateNotificationInput,
): Promise<Notification | null> {
  return insert(deps, CreateNotificationInputSchema.parse(raw));
}

async function createFromQueuedJob(
  deps: NotificationsServiceDeps,
  raw: CreateNotificationInput,
): Promise<Notification | null> {
  return insert(deps, QueuedNotificationInputSchema.parse(raw));
}

async function insert(
  deps: NotificationsServiceDeps,
  input: CreateNotificationInput,
): Promise<Notification | null> {
  const [record] = await deps.drizzle.db
    .insert(notification)
    .values({
      ...input,
      params: input.params ?? null,
      data: input.data ?? null,
      eventId: input.eventId ?? null,
    })
    .onConflictDoNothing({ target: notification.eventId })
    .returning();
  if (!record) {
    if (input.eventId) {
      return null;
    }
    throw new NotificationInsertFailedError();
  }
  deps.events.emit('notifications.created', {
    notificationId: record.id,
    userId: input.userId,
  });
  return record;
}

async function listForUser(
  deps: NotificationsServiceDeps,
  {
    userId,
    page,
    limit,
    sortBy = 'createdAt',
    sortOrder,
  }: PaginationOptions<{ userId: User['id'] }, NotificationSortBy>,
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const where = eq(notification.userId, userId);
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(notification)
      .where(where)
      .orderBy(dir(notification[sortBy]))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(notification).where(where),
  ]);
  return { items: rows, total: Number(n), page, limit };
}

async function unreadCount(deps: NotificationsServiceDeps, userId: User['id']) {
  const [{ n }] = await deps.drizzle.db
    .select({ n: count() })
    .from(notification)
    .where(and(eq(notification.userId, userId), isNull(notification.readAt)));
  return Number(n);
}

async function markRead(deps: NotificationsServiceDeps, id: string, userId: User['id']) {
  const record = findOneOrThrow(
    await deps.drizzle.db.select().from(notification).where(eq(notification.id, id)),
    new NotificationNotFoundError(id),
  );
  assertOwnership(record.userId, userId, new NotificationOwnershipError());
  const updated = findOneOrThrow(
    await deps.drizzle.db
      .update(notification)
      .set({ readAt: new Date() })
      .where(eq(notification.id, id))
      .returning(),
    new NotificationNotFoundError(id),
  );
  return updated;
}

async function markAllRead(deps: NotificationsServiceDeps, userId: User['id']) {
  const rows = await deps.drizzle.db
    .update(notification)
    .set({ readAt: new Date() })
    .where(and(eq(notification.userId, userId), isNull(notification.readAt)))
    .returning({ id: notification.id });
  return { count: rows.length };
}

async function purgeExpired(deps: NotificationsServiceDeps, retentionDays: number) {
  const cutoff = new Date(Date.now() - retentionDays * DAY_MS);
  const result = await deps.drizzle.db
    .delete(notification)
    .where(lt(notification.createdAt, cutoff));
  return { count: result.rowCount ?? 0 };
}

export function createNotificationsService(deps: NotificationsServiceDeps) {
  return {
    getById: (id: string) => getById(deps, id),
    create: (raw: CreateNotificationInput) => create(deps, raw),
    createFromQueuedJob: (raw: CreateNotificationInput) => createFromQueuedJob(deps, raw),
    listForUser: (input: PaginationOptions<{ userId: User['id'] }, NotificationSortBy>) =>
      listForUser(deps, input),
    unreadCount: (userId: User['id']) => unreadCount(deps, userId),
    markRead: (id: string, userId: User['id']) => markRead(deps, id, userId),
    markAllRead: (userId: User['id']) => markAllRead(deps, userId),
    purgeExpired: (retentionDays: number) => purgeExpired(deps, retentionDays),
  };
}

export type NotificationsService = ReturnType<typeof createNotificationsService>;
