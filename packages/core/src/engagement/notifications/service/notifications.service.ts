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

export class NotificationsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly events: EventBus,
  ) {}

  async getById(id: string): Promise<Notification | null> {
    const [record] = await this.drizzle.db
      .select()
      .from(notification)
      .where(eq(notification.id, id));
    return record ?? null;
  }

  async create(raw: CreateNotificationInput): Promise<Notification | null> {
    return this.insert(CreateNotificationInputSchema.parse(raw));
  }

  async createFromQueuedJob(raw: CreateNotificationInput): Promise<Notification | null> {
    return this.insert(QueuedNotificationInputSchema.parse(raw));
  }

  private async insert(input: CreateNotificationInput): Promise<Notification | null> {
    const [record] = await this.drizzle.db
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
    this.events.emit('notifications.created', {
      notificationId: record.id,
      userId: input.userId,
    });
    return record;
  }

  async listForUser({
    userId,
    page,
    limit,
    sortBy = 'createdAt',
    sortOrder,
  }: PaginationOptions<{ userId: User['id'] }, NotificationSortBy>) {
    const dir = sortOrder === 'asc' ? asc : desc;
    const where = eq(notification.userId, userId);
    const [rows, [{ n }]] = await Promise.all([
      this.drizzle.db
        .select()
        .from(notification)
        .where(where)
        .orderBy(dir(notification[sortBy]))
        .limit(limit)
        .offset(pageToOffset(page, limit)),
      this.drizzle.db.select({ n: count() }).from(notification).where(where),
    ]);
    return { items: rows, total: Number(n), page, limit };
  }

  async unreadCount(userId: User['id']) {
    const [{ n }] = await this.drizzle.db
      .select({ n: count() })
      .from(notification)
      .where(and(eq(notification.userId, userId), isNull(notification.readAt)));
    return Number(n);
  }

  async markRead(id: string, userId: User['id']) {
    const record = findOneOrThrow(
      await this.drizzle.db.select().from(notification).where(eq(notification.id, id)),
      new NotificationNotFoundError(id),
    );
    assertOwnership(record.userId, userId, new NotificationOwnershipError());
    const updated = findOneOrThrow(
      await this.drizzle.db
        .update(notification)
        .set({ readAt: new Date() })
        .where(eq(notification.id, id))
        .returning(),
      new NotificationNotFoundError(id),
    );
    return updated;
  }

  async markAllRead(userId: User['id']) {
    const rows = await this.drizzle.db
      .update(notification)
      .set({ readAt: new Date() })
      .where(and(eq(notification.userId, userId), isNull(notification.readAt)))
      .returning({ id: notification.id });
    return { count: rows.length };
  }

  async purgeExpired(retentionDays: number) {
    const cutoff = new Date(Date.now() - retentionDays * DAY_MS);
    const result = await this.drizzle.db
      .delete(notification)
      .where(lt(notification.createdAt, cutoff));
    return { count: result.rowCount ?? 0 };
  }
}
