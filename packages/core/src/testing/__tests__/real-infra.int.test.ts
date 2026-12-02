import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { user } from '../../pam/identity/schema/index.js';
import { createTestDb, createTestRedis, redisUrlForWorker } from '../real-infra.js';
import { seedUser } from '../seed-player.js';

it('clones the migrated schema while isolating data and leaving the process database URL intact', async () => {
  const databaseUrl = process.env['DATABASE_URL'];
  const first = await createTestDb();
  try {
    const second = await createTestDb();
    try {
      const account = await seedUser(first);
      const [row] = await second.drizzle.db
        .select({ users: count() })
        .from(user)
        .where(eq(user.id, account.id));

      expect(first.url).not.toBe(second.url);
      expect(row?.users).toBe(0);
      expect(process.env['DATABASE_URL']).toBe(databaseUrl);
    } finally {
      await second.drop();
    }
  } finally {
    await first.drop();
  }
});

it('selects the same Redis database for both the worker URL and the test client', async () => {
  const redis = await createTestRedis();
  try {
    const key = randomUUID();
    await redis.client.set(key, 'fixture');
    const info = await redis.client.clientInfo();
    expect(info.db).toBeGreaterThanOrEqual(1);
    expect(info.db).toBeLessThanOrEqual(7);
    expect(new URL(redisUrlForWorker()).pathname).toBe('/' + info.db);
    expect(await redis.client.getDel(key)).toBe('fixture');
  } finally {
    await redis.quit();
  }
}, 600_000);
