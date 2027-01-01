import { randomUUID } from 'node:crypto';
import { createClient, type RedisClientType } from 'redis';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JOB_QUEUE, queue, type DomainEventName } from '@openora/core/contracts';
import { DRIZZLE, eventOutbox, type DrizzleTx } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { game, gameCategoryGame, gameProvider } from '@openora/core/casino/schema/gaming';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  newStaff,
  readJson,
  type E2e,
  type TestClient,
} from '../index.js';

const CATEGORIES_PATH = '/backoffice/gaming/categories';

let e2e: E2e;
let admin: TestClient;
let redis: RedisClientType;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
  redis = createClient({ url: e2e.app.redisUrl });
  await redis.connect();
}, 120_000);

afterAll(async () => {
  await redis?.quit();
  await closeE2e(e2e);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

async function newProvider() {
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `cat-del-prov-${randomUUID()}`, name: 'Category Delete Provider' })
    .returning();
  return provider!.id;
}

async function newGames(providerId: string, total: number) {
  const rows = await db()
    .insert(game)
    .values(
      Array.from({ length: total }, () => ({
        name: 'Category Delete Game',
        slug: `cat-del-game-${randomUUID()}`,
        providerId,
        aggregator: 'category-delete-e2e',
        isActive: true,
        reviewStatus: 'approved' as const,
      })),
    )
    .returning({ id: game.id });
  return rows.map((row) => row.id);
}

async function newCategory(overrides: object = {}) {
  const res = await admin.post(CATEGORIES_PATH, {
    name: 'Doomed Category',
    slug: `cat-del-${randomUUID()}`,
    ...overrides,
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const { id, slug } = await readJson(res);
  return { id: String(id), slug: String(slug) };
}

const newRuleCategory = (providerId: string) =>
  newCategory({
    membershipMode: 'rule',
    membershipRule: [{ key: 'providers', params: { providerIds: [providerId] } }],
  });

const addToCategory = (categoryId: string, gameIds: string[]) =>
  admin.post('/backoffice/gaming/games/bulk/categories', { categoryIds: [categoryId], gameIds });

const deleteCategory = (id: string, client = admin) => client.del(`${CATEGORIES_PATH}/${id}`);

const linksOf = (categoryId: string) =>
  db().select().from(gameCategoryGame).where(eq(gameCategoryGame.categoryId, categoryId));

const outboxRows = (topic: DomainEventName, categoryId: string) =>
  db()
    .select()
    .from(eventOutbox)
    .where(
      and(eq(eventOutbox.topic, topic), sql`${eventOutbox.payload}->>'categoryId' = ${categoryId}`),
    );

async function enqueueJob(name: string, payload: object) {
  const { id } = await e2e.app.container.get(JOB_QUEUE).enqueue(queue(name), payload);
  return { name, id };
}

async function expectCompletedFirstTime({ name, id }: { name: string; id: string }) {
  await expect
    .poll(() => redis.zScore(`bull:${name}:completed`, id), { timeout: 30_000 })
    .not.toBeNull();
  expect(await redis.hGet(`bull:${name}:${id}`, 'atm')).toBe('1');
}

async function whileHolding(
  lock: (tx: DrizzleTx) => Promise<unknown>,
  during: () => Promise<unknown>,
) {
  await db().transaction(async (tx) => {
    await lock(tx);
    await during();
  });
}

const lockGame = (gameId: string) => (tx: DrizzleTx) =>
  tx.select({ id: game.id }).from(game).where(eq(game.id, gameId)).for('update');

const waitForLockWait = (table: string, strength: string) =>
  vi.waitFor(
    async () => {
      const { rows } = await db().execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_stat_activity
            where datname = current_database()
              and wait_event_type = 'Lock'
              and query ilike ${`%from "${table}"%for ${strength}%`}`,
      );
      expect(rows[0]?.waiting).toBe(1);
    },
    { timeout: 10_000, interval: 20 },
  );

describe('deleting a game category', () => {
  it('removes the category and its links, keeps the games, and audits it once', async () => {
    const gameIds = await newGames(await newProvider(), 2);
    const { id, slug } = await newCategory();
    expect((await addToCategory(id, gameIds)).status).toBe(200);
    expect((await e2e.app.app.request(`/gaming/categories/${slug}`)).status).toBe(200);

    const res = await deleteCategory(id);

    expect(res.status).toBe(200);
    expect(await res.json()).toBe(true);
    expect((await admin.get(`${CATEGORIES_PATH}/${id}`)).status).toBe(404);
    expect((await e2e.app.app.request(`/gaming/categories/${slug}`)).status).toBe(404);
    expect(await linksOf(id)).toEqual([]);
    expect(await db().select().from(game).where(inArray(game.id, gameIds))).toHaveLength(2);

    const events = await outboxRows('gaming.category.deleted', id);
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({
      categoryId: id,
      actorId: expect.any(String),
      before: { slug, name: 'Doomed Category', isActive: true, membershipMode: 'manual' },
      after: { deleted: true, affectedGameCount: 2 },
    });

    await flushAudit(e2e.app);
    const audited = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.resourceId, id), eq(auditLog.action, 'gaming.category.deleted')));
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      eventId: events[0]?.eventId,
      actorType: 'admin',
      resourceType: 'game_category',
      before: { slug },
      after: { deleted: true, affectedGameCount: 2 },
    });
  });

  it('deletes an inactive rule-mode category', async () => {
    const providerId = await newProvider();
    const [gameId] = await newGames(providerId, 1);
    const { id } = await newRuleCategory(providerId);
    expect(await linksOf(id)).toMatchObject([{ gameId }]);
    expect((await admin.patch(`${CATEGORIES_PATH}/${id}`, { isActive: false })).status).toBe(200);

    expect((await deleteCategory(id)).status).toBe(200);

    expect(await linksOf(id)).toEqual([]);
  });

  it('answers 404 for an unknown and an already deleted id', async () => {
    expect((await deleteCategory(randomUUID())).status).toBe(404);

    const { id } = await newCategory();
    expect((await deleteCategory(id)).status).toBe(200);
    expect((await deleteCategory(id)).status).toBe(404);
    expect(await outboxRows('gaming.category.deleted', id)).toHaveLength(1);
  });

  it('refuses staff without game-config delete', async () => {
    const { id } = await newCategory();
    const readOnly = await newStaff(e2e.app, 'category-delete-reader', 'admin');

    expect((await deleteCategory(id, readOnly.client)).status).toBe(403);

    expect((await admin.get(`${CATEGORIES_PATH}/${id}`)).status).toBe(200);
  });
});

describe('work racing a category delete', () => {
  it('completes rank and membership jobs queued for a deleted category', async () => {
    const { id } = await newRuleCategory(await newProvider());
    expect((await deleteCategory(id)).status).toBe(200);

    await expectCompletedFirstTime(await enqueueJob('gaming.category.rank', { categoryId: id }));
    await expectCompletedFirstTime(
      await enqueueJob('gaming.category.membership', { categoryId: id, trigger: 'schedule' }),
    );
  });

  it('ends a running membership evaluation quietly when its category is deleted', async () => {
    const providerId = await newProvider();
    const { id } = await newRuleCategory(providerId);
    const evaluatedOnCreate = await outboxRows('gaming.category.membership_evaluated', id);
    const [gameId] = await newGames(providerId, 1);
    let job = { name: '', id: '' };

    await whileHolding(lockGame(gameId!), async () => {
      job = await enqueueJob('gaming.category.membership', { categoryId: id, trigger: 'event' });
      await waitForLockWait('game', 'key share');
      expect((await deleteCategory(id)).status).toBe(200);
    });

    await expectCompletedFirstTime(job);
    expect(await linksOf(id)).toEqual([]);
    expect(await outboxRows('gaming.category.membership_evaluated', id)).toHaveLength(
      evaluatedOnCreate.length,
    );
    expect(await outboxRows('gaming.category.membership_evaluation.failed', id)).toEqual([]);
  });

  it('answers 404 to a bulk add that loses to the delete', async () => {
    const [gameId] = await newGames(await newProvider(), 1);
    const { id } = await newCategory();
    const adding: Promise<Response>[] = [];

    await whileHolding(lockGame(gameId!), async () => {
      adding.push(addToCategory(id, [gameId!]));
      await waitForLockWait('game', 'key share');
      expect((await deleteCategory(id)).status).toBe(200);
    });

    expect((await Promise.all(adding)).map((res) => res.status)).toEqual([404]);
    expect(await linksOf(id)).toEqual([]);
  });

  it('counts and removes a link committed while the delete waits', async () => {
    const [gameId] = await newGames(await newProvider(), 1);
    const { id } = await newCategory();
    const deleting: Promise<Response>[] = [];

    await whileHolding(
      (tx) => tx.insert(gameCategoryGame).values({ gameId: gameId!, categoryId: id }),
      async () => {
        deleting.push(deleteCategory(id));
        await waitForLockWait('game_category', 'update');
      },
    );

    expect((await Promise.all(deleting)).map((res) => res.status)).toEqual([200]);
    expect(await linksOf(id)).toEqual([]);
    const [event] = await outboxRows('gaming.category.deleted', id);
    expect(event?.payload).toMatchObject({ after: { deleted: true, affectedGameCount: 1 } });
  });
});
