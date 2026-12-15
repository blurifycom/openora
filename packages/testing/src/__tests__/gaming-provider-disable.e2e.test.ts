import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

type ProviderE2e = E2e & { admin: TestClient };

let e2e: ProviderE2e;

beforeAll(async () => {
  const booted = await bootE2e();
  try {
    e2e = { ...booted, admin: await asAdmin(booted.app.app) };
  } catch (err) {
    await closeE2e(booted);
    throw err;
  }
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

async function seedProviderWithGames(count: number) {
  const token = `prov-${randomUUID()}`;
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: token, name: 'Switchable Provider', isActive: true })
    .returning();
  const games = await db()
    .insert(game)
    .values(
      Array.from({ length: count }, (_, index) => ({
        name: `${token} game ${index}`,
        slug: `${token}-game-${index}`,
        providerId: provider!.id,
        aggregator: 'provider-switch-e2e',
        isActive: true,
        reviewStatus: 'approved' as const,
      })),
    )
    .returning();
  await backfillLedgerGames(db());
  return { token, providerId: provider!.id, slugs: games.map((item) => item.slug) };
}

async function lobbySlugs(token: string): Promise<string[]> {
  const res = await e2e.app.app.request(`/lobby/search?q=${encodeURIComponent(token)}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { slug: string }[]).map((item) => item.slug);
}

async function launch(client: TestClient, gameId: string): Promise<number> {
  const res = await client.post('/gaming/rounds/start', {
    gameId,
    currency: 'USD',
    betAmount: '1',
  });
  return res.status;
}

describe('disabling a provider hides and blocks all of its games', () => {
  it('hides every game of a disabled provider from the lobby and refuses launching it', async () => {
    const seeded = await seedProviderWithGames(2);
    const gameIds = await db()
      .select({ id: game.id, slug: game.slug })
      .from(game)
      .where(eq(game.providerId, seeded.providerId));
    const player = await registerEligiblePlayer(e2e, 'provider-switch');
    expect(
      (
        await player.client.post('/wallet/deposit', {
          amount: '100',
          currency: 'USD',
          idempotencyKey: randomUUID(),
        })
      ).status,
    ).toBe(200);

    expect((await lobbySlugs(seeded.token)).sort()).toEqual([...seeded.slugs].sort());
    for (const { id } of gameIds) {
      expect(await launch(player.client, id)).toBe(200);
    }

    const disabled = await e2e.admin.patch(`/backoffice/gaming/providers/${seeded.providerId}`, {
      isActive: false,
    });
    expect(disabled.status).toBe(200);

    expect(await lobbySlugs(seeded.token)).toEqual([]);
    for (const { id } of gameIds) {
      expect(await launch(player.client, id)).toBe(404);
    }

    await flushAudit(e2e.app);
    const audit = await db()
      .select({ before: auditLog.before, after: auditLog.after, actorId: auditLog.actorId })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'gaming.provider.updated'),
          eq(auditLog.resourceId, seeded.providerId),
        ),
      );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorId).not.toBeNull();
    expect(audit[0]?.before).toMatchObject({ isActive: true });
    expect(audit[0]?.after).toMatchObject({ isActive: false });

    const enabled = await e2e.admin.patch(`/backoffice/gaming/providers/${seeded.providerId}`, {
      isActive: true,
    });
    expect(enabled.status).toBe(200);
    expect((await lobbySlugs(seeded.token)).sort()).toEqual([...seeded.slugs].sort());
    for (const { id } of gameIds) {
      expect(await launch(player.client, id)).toBe(200);
    }
  });
});
