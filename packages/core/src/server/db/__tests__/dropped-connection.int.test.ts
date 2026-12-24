import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { DrizzleService } from '../drizzle.service.js';

let db: TestDb;
let service: DrizzleService;

beforeAll(async () => {
  db = await createTestDb();
  service = new DrizzleService(db.url);
});

afterAll(async () => {
  await service.dispose();
  await db.drop();
});

async function collectUncaught(run: () => Promise<void>): Promise<unknown[]> {
  const uncaught: unknown[] = [];
  const collect = (err: unknown) => uncaught.push(err);
  const previous = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', collect);
  try {
    await run();
  } finally {
    process.off('uncaughtException', collect);
    previous.forEach((listener) => process.on('uncaughtException', listener));
  }
  return uncaught;
}

async function dropConnection(pid: number) {
  await db.drizzle.db.execute(sql`select pg_terminate_backend(${pid})`);
  await expect
    .poll(async () => {
      const { rows } = await db.drizzle.db.execute(
        sql`select 1 from pg_stat_activity where pid = ${pid}`,
      );
      return rows.length;
    })
    .toBe(0);
}

describe('a connection dropped while a transaction holds it', () => {
  it('fails that transaction only and never reaches the process as an uncaught exception', async () => {
    const uncaught = await collectUncaught(async () => {
      const interrupted = service.db.transaction(async (tx) => {
        const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        await dropConnection(Number(rows[0]?.pid));
        await tx.execute(sql`select 1`);
      });
      await expect(interrupted).rejects.toThrow();
    });

    expect(uncaught).toEqual([]);
    const { rows } = await service.db.execute(sql`select 1 as ok`);
    expect(rows).toEqual([{ ok: 1 }]);
  });
});
