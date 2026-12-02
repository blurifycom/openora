import { createClient } from 'redis';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DRIZZLE, eventOutbox } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import { ledgerPlayEligibility } from '@openora/core/wallet/schema';
import type { E2e } from './e2e.js';
import { registerAndMaterializePlayer, uniqueUsername } from './register.js';

const POLL_MS = 100;
const POLL_TIMEOUT_MS = 30_000;
const PLAY_ELIGIBILITY_TOPIC = 'identity.play_eligibility.changed';
const PLAY_ELIGIBILITY_STREAM = `oss:evt:${PLAY_ELIGIBILITY_TOPIC}`;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function eventually(reached: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await reached())) {
    if (Date.now() >= deadline) {
      throw new Error(`condition not met within ${POLL_TIMEOUT_MS}ms`);
    }
    await delay(POLL_MS);
  }
}

async function playEligibilityStreamConsumed(e2e: E2e): Promise<boolean> {
  const redis = createClient({ url: e2e.app.redisUrl });
  await redis.connect();
  try {
    const stream = await redis.xInfoStream(PLAY_ELIGIBILITY_STREAM);
    const groups = await redis.xInfoGroups(PLAY_ELIGIBILITY_STREAM);
    return (
      groups.length > 0 &&
      groups.every(
        (group) =>
          group.pending === 0 &&
          String(group['last-delivered-id']) === String(stream['last-generated-id']),
      )
    );
  } finally {
    redis.destroy();
  }
}

export async function playEligibilityProjected(e2e: E2e, userId: string): Promise<boolean> {
  const db = e2e.app.container.get(DRIZZLE).db;
  const [account] = await db
    .select({ version: user.playEligibilityVersion })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  const [projected] = await db
    .select({ version: ledgerPlayEligibility.version })
    .from(ledgerPlayEligibility)
    .where(eq(ledgerPlayEligibility.userId, userId))
    .limit(1);
  const unrelayed = await db
    .select({ eventId: eventOutbox.eventId })
    .from(eventOutbox)
    .where(
      and(
        eq(eventOutbox.topic, PLAY_ELIGIBILITY_TOPIC),
        sql`${eventOutbox.payload}->>'userId' = ${userId}`,
        isNull(eventOutbox.publishedAt),
      ),
    )
    .limit(1);
  return (
    account !== undefined &&
    projected?.version === account.version &&
    unrelayed.length === 0 &&
    (await playEligibilityStreamConsumed(e2e))
  );
}

export async function registerEligiblePlayer(
  e2e: E2e,
  prefix: string,
): ReturnType<typeof registerAndMaterializePlayer> {
  const player = await registerAndMaterializePlayer(e2e.app, {
    email: `${uniqueUsername(prefix)}@example.test`,
  });
  await eventually(() => playEligibilityProjected(e2e, player.userId));
  return player;
}
