import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { and, eq, like, sql } from 'drizzle-orm';
import { DRIZZLE, EVENT_BUS, eventOutbox, processedEvents } from '@openora/core/server';
import type { DomainEventName, DomainEventPayload } from '@openora/core/contracts';
import {
  autoWithdrawalPlugin,
  bootWalletE2e,
  closeWalletE2e,
  newFundedPlayer,
  requestWithdrawalId,
  transactionById,
  waitForAudit,
  waitForCompleted,
  type WalletE2e,
} from './support/wallet.js';
import { payoutsFor } from './support/test-withdrawal-adapter-plugin.js';
import {
  holdScreeningOf,
  screenAddressAs,
  screeningsOf,
} from './support/test-withdrawal-screener-plugin.js';

let e2e: WalletE2e;

const pluginPath = (file: string) => fileURLToPath(new URL(file, import.meta.url));

beforeAll(async () => {
  e2e = await bootWalletE2e([
    autoWithdrawalPlugin,
    {
      id: 'testing-withdrawal-adapter',
      path: pluginPath('./support/test-withdrawal-adapter-plugin.ts'),
    },
    {
      id: 'testing-withdrawal-screener',
      path: pluginPath('./support/test-withdrawal-screener-plugin.ts'),
    },
  ]);
  const seeded = await e2e.admin.put('/wallet/auto-withdrawal-config', {
    fiatThreshold: '1000',
    cryptoThreshold: '1000',
    excludeRiskFlags: [],
    velocityCount: null,
    velocityWindowHours: 24,
  });
  if (seeded.status !== 200) {
    throw new Error(`seed auto-withdrawal config failed (${seeded.status})`);
  }
}, 60_000);

afterAll(() => closeWalletE2e(e2e));

const verdictsFor = (transactionId: string) =>
  e2e.app.container
    .get(DRIZZLE)
    .db.select({ payload: eventOutbox.payload })
    .from(eventOutbox)
    .where(
      and(
        eq(eventOutbox.topic, 'tag.withdrawal.screened'),
        sql`${eventOutbox.payload}->>'transactionId' = ${transactionId}`,
      ),
    );

const publish = <T extends DomainEventName>(topic: T, payload: DomainEventPayload<T>) =>
  e2e.app.container
    .get(DRIZZLE)
    .db.transaction((tx) => e2e.app.container.get(EVENT_BUS).emitInTransaction(tx, topic, payload));

const waitForWalletHandledVerdicts = (transactionId: string, count: number) =>
  vi.waitFor(
    async () => {
      const handled = await e2e.app.container
        .get(DRIZZLE)
        .db.select({ eventId: processedEvents.eventId })
        .from(processedEvents)
        .innerJoin(eventOutbox, eq(eventOutbox.eventId, processedEvents.eventId))
        .where(
          and(
            like(processedEvents.consumer, '%wallet/tag.withdrawal.screened'),
            sql`${eventOutbox.payload}->>'transactionId' = ${transactionId}`,
          ),
        );
      expect(handled).toHaveLength(count);
    },
    { timeout: 10_000, interval: 50 },
  );

const waitForScreening = (transactionId: string) =>
  vi.waitFor(
    () => {
      const calls = screeningsOf(transactionId);
      if (calls.length === 0) {
        throw new Error(`withdrawal ${transactionId} was not screened yet`);
      }
      return calls;
    },
    { timeout: 10_000, interval: 50 },
  );

const waitForVerdict = (transactionId: string) =>
  vi.waitFor(
    async () => {
      const [verdict] = await verdictsFor(transactionId);
      if (!verdict) {
        throw new Error(`no verdict for ${transactionId} yet`);
      }
      return verdict.payload;
    },
    { timeout: 10_000, interval: 50 },
  );

describe('withdrawal screener bound by an overlay', () => {
  it('a withdrawal the screener clears is auto-approved and paid, and the screener saw its destination', async () => {
    const player = await newFundedPlayer(e2e);

    const id = await requestWithdrawalId(player.client, player, {
      destinationAddress: player.destinationAddress,
    });

    const paid = await waitForCompleted(e2e, id);
    expect(await waitForScreening(id)).toEqual([
      {
        userId: player.userId,
        playerId: player.playerId,
        transactionId: id,
        amount: expect.stringMatching(/^10(\.0+)?$/),
        currency: player.currency,
        rail: paid.rail,
        network: 'TESTCHAIN',
        destinationAddress: player.destinationAddress,
        destinationTag: null,
      },
    ]);
    expect(await waitForVerdict(id)).toEqual(
      expect.objectContaining({ reviewRequired: false, screenerReviewRequired: false }),
    );
    expect(payoutsFor(id)).toHaveLength(1);
  });

  it('a withdrawal the screener flags is held for a person, and a later clearing verdict does not release it', async () => {
    const player = await newFundedPlayer(e2e);
    screenAddressAs(player.destinationAddress, 'review');

    const id = await requestWithdrawalId(player.client, player, {
      destinationAddress: player.destinationAddress,
    });

    expect(await waitForVerdict(id)).toEqual(
      expect.objectContaining({ reviewRequired: true, screenerReviewRequired: true }),
    );
    await waitForWalletHandledVerdicts(id, 1);
    expect(await transactionById(e2e, id)).toEqual(
      expect.objectContaining({
        status: 'on_hold',
        reviewedBy: null,
        reviewReason: 'withdrawal screener asked for a review',
      }),
    );
    expect(await waitForAudit(e2e, 'wallet.withdrawal.held', player.playerId)).toEqual([
      expect.objectContaining({
        actorType: 'system',
        after: expect.objectContaining({ transactionId: id, status: 'on_hold' }),
      }),
    ]);

    await publish('tag.withdrawal.screened', {
      userId: player.userId,
      transactionId: id,
      reviewRequired: false,
      screenerReviewRequired: false,
    });
    await waitForWalletHandledVerdicts(id, 2);
    expect((await transactionById(e2e, id))?.status).toBe('on_hold');
    expect(payoutsFor(id)).toEqual([]);
  });

  it('a screener that throws leaves the withdrawal unscreened and waiting, with no verdict', async () => {
    const player = await newFundedPlayer(e2e);
    screenAddressAs(player.destinationAddress, 'unavailable');

    const id = await requestWithdrawalId(player.client, player, {
      destinationAddress: player.destinationAddress,
    });

    await waitForScreening(id);
    const control = await newFundedPlayer(e2e);
    const controlId = await requestWithdrawalId(control.client, control, {
      destinationAddress: control.destinationAddress,
    });
    await waitForCompleted(e2e, controlId);
    expect(await verdictsFor(id)).toEqual([]);
    expect((await transactionById(e2e, id))?.status).toBe('pending');
    expect(payoutsFor(id)).toEqual([]);
  });

  it('a screening the vendor is slow to answer does not hold another player withdrawal', async () => {
    const slow = await newFundedPlayer(e2e);
    const release = holdScreeningOf(slow.destinationAddress);
    onTestFinished(release);
    const slowId = await requestWithdrawalId(slow.client, slow, {
      destinationAddress: slow.destinationAddress,
    });
    await waitForScreening(slowId);

    const other = await newFundedPlayer(e2e);
    const otherId = await requestWithdrawalId(other.client, other, {
      destinationAddress: other.destinationAddress,
    });
    await waitForCompleted(e2e, otherId);
    expect(await verdictsFor(slowId)).toEqual([]);

    release();
    expect(await waitForVerdict(slowId)).toEqual(
      expect.objectContaining({ reviewRequired: false, screenerReviewRequired: false }),
    );
    await waitForCompleted(e2e, slowId);
    expect(screeningsOf(slowId)).toHaveLength(1);
    expect(payoutsFor(slowId)).toHaveLength(1);
  });

  it('a verdict that does not say what the screener answered is not auto-approved', async () => {
    const player = await newFundedPlayer(e2e);
    screenAddressAs(player.destinationAddress, 'unavailable');
    const id = await requestWithdrawalId(player.client, player, {
      destinationAddress: player.destinationAddress,
    });
    await waitForScreening(id);

    await publish('tag.withdrawal.screened', {
      userId: player.userId,
      transactionId: id,
      reviewRequired: false,
    });
    await waitForWalletHandledVerdicts(id, 1);

    expect((await transactionById(e2e, id))?.status).toBe('pending');
    expect(payoutsFor(id)).toEqual([]);
  });

  it('a requested event without a rail asks for a review without calling the screener', async () => {
    const player = await newFundedPlayer(e2e);
    const transactionId = randomUUID();

    await publish('wallet.withdrawal.requested', {
      userId: player.userId,
      playerId: player.playerId,
      transactionId,
      amount: '10',
      currency: player.currency,
    });

    expect(await waitForVerdict(transactionId)).toEqual(
      expect.objectContaining({ reviewRequired: true, screenerReviewRequired: true }),
    );
    expect(screeningsOf(transactionId)).toEqual([]);
  });
});
