import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MESSAGE_BROKER, type EventEnvelope } from '@openora/core/contracts';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, type E2e } from '../index.js';
import { TRIGGER_TEST_TOPIC, heardTriggers } from './support/test-agent-trigger-plugin.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-agent-trigger',
        path: fileURLToPath(new URL('./support/test-agent-trigger-plugin.ts', import.meta.url)),
      },
    ],
  });
}, 120_000);

afterAll(async () => {
  await closeE2e(e2e);
});

const ledgerGamesProjected = (): EventEnvelope => ({
  eventId: randomUUID(),
  topic: TRIGGER_TEST_TOPIC,
  payload: {
    games: [{ gameId: randomUUID(), providerId: randomUUID(), gameType: 'casino', version: 1 }],
  },
  occurredAt: new Date().toISOString(),
  schemaVersion: 1,
});

describe('agent trigger redelivery', () => {
  it('runs each listener once for an event that is delivered twice', async () => {
    const broker = e2e.app.container.get(MESSAGE_BROKER);
    const delivered = ledgerGamesProjected();
    const later = ledgerGamesProjected();

    await broker.publish(delivered);
    await broker.publish(delivered);
    await broker.publish(later);

    const once = [delivered.eventId, later.eventId];
    await vi.waitFor(
      () => {
        expect(heardTriggers.first).toContain(later.eventId);
        expect(heardTriggers.second).toContain(later.eventId);
      },
      { timeout: 15_000 },
    );
    expect(heardTriggers).toEqual({ first: once, second: once });
  });
});
