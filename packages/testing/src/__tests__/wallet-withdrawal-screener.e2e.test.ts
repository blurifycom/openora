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
  saveMaturedWithdrawalAddress,
  transactionById,
  waitForAudit,
  waitForCompleted,
  type WalletE2e,
} from './support/wallet.js';
import { payoutsFor } from './support/test-withdrawal-adapter-plugin.js';
import {
  releaseHungScreenings,
  screenAddressAs,
  screeningsOf,
} from './support/test-withdrawal-screener-plugin.js';

let e2e: WalletE2e;

const pluginPath = (file: string) => fileURLToPath(new URL(file, import.meta.url));

const autoWithdrawalConfig = (excludeRiskFlags: string[]) =>
  e2e.admin.put('/wallet/auto-withdrawal-config', {
    fiatThreshold: '1000',
    cryptoThreshold: '1000',
    excludeRiskFlags,
    velocityCount: null,
    velocityWindowHours: 24,
  });

const withdrawalReviewRule = (threshold: string | null) =>
  e2e.admin.put('/tag-rule/withdrawal_review', {
    tagKey: 'withdrawal_review',
    isEnabled: threshold !== null,
    threshold,
    thresholdDays: null,
    thresholdCount: null,
  });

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
  const seeded = await autoWithdrawalConfig([]);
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

const waitForHandled = (consumer: string, transactionId: string, count: number) =>
  vi.waitFor(
    async () => {
      const handled = await e2e.app.container
        .get(DRIZZLE)
        .db.select({ eventId: processedEvents.eventId })
        .from(processedEvents)
        .innerJoin(eventOutbox, eq(eventOutbox.eventId, processedEvents.eventId))
        .where(
          and(
            like(processedEvents.consumer, `%${consumer}`),
            sql`${eventOutbox.payload}->>'transactionId' = ${transactionId}`,
          ),
        );
      expect(handled).toHaveLength(count);
    },
    { timeout: 10_000, interval: 50 },
  );

const waitForWalletHandledVerdicts = (transactionId: string, count: number) =>
  waitForHandled('wallet/tag.withdrawal.screened', transactionId, count);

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

const waitForVerdict = (transactionId: string, timeout = 10_000) =>
  vi.waitFor(
    async () => {
      const [verdict] = await verdictsFor(transactionId);
      if (!verdict) {
        throw new Error(`no verdict for ${transactionId} yet`);
      }
      return verdict.payload;
    },
    { timeout, interval: 50 },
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

  it('a screening stuck on a slow provider does not hold up the next withdrawal', async () => {
    const slow = await newFundedPlayer(e2e);
    screenAddressAs(slow.destinationAddress, 'hang');
    onTestFinished(releaseHungScreenings);
    const slowId = await requestWithdrawalId(slow.client, slow, {
      destinationAddress: slow.destinationAddress,
    });
    await waitForScreening(slowId);

    const next = await newFundedPlayer(e2e);
    const nextId = await requestWithdrawalId(next.client, next, {
      destinationAddress: next.destinationAddress,
    });

    expect(await waitForVerdict(nextId)).toEqual(
      expect.objectContaining({ reviewRequired: false, screenerReviewRequired: false }),
    );
    await waitForCompleted(e2e, nextId);
    expect(await verdictsFor(slowId)).toEqual([]);
    expect((await transactionById(e2e, slowId))?.status).toBe('pending');

    releaseHungScreenings();
    expect(await waitForVerdict(slowId)).toEqual(
      expect.objectContaining({ reviewRequired: true, screenerReviewRequired: true }),
    );
    await waitForWalletHandledVerdicts(slowId, 1);
    expect((await transactionById(e2e, slowId))?.status).toBe('on_hold');
    expect(screeningsOf(slowId)).toHaveLength(1);
    expect(payoutsFor(slowId)).toEqual([]);
  });

  it('a withdrawal over the review threshold holds the next one while its screening still runs', async () => {
    const player = await newFundedPlayer(e2e);
    expect((await autoWithdrawalConfig(['withdrawal_review'])).status).toBe(200);
    expect((await withdrawalReviewRule('50')).status).toBe(200);
    onTestFinished(async () => {
      releaseHungScreenings();
      await withdrawalReviewRule(null);
      await autoWithdrawalConfig([]);
    });
    screenAddressAs(player.destinationAddress, 'hang');
    const largeId = await requestWithdrawalId(player.client, player, {
      destinationAddress: player.destinationAddress,
      amount: '60',
    });
    await waitForScreening(largeId);

    const smallAddress = await saveMaturedWithdrawalAddress(e2e, player, player.currency);
    const smallId = await requestWithdrawalId(player.client, player, {
      destinationAddress: smallAddress,
    });

    expect(await waitForVerdict(smallId)).toEqual(
      expect.objectContaining({ reviewRequired: false, screenerReviewRequired: false }),
    );
    await waitForWalletHandledVerdicts(smallId, 1);
    expect((await transactionById(e2e, smallId))?.status).toBe('pending');
    expect(payoutsFor(smallId)).toEqual([]);
  });

  it('a screening that fails once is retried and the withdrawal goes on', async () => {
    const player = await newFundedPlayer(e2e);
    screenAddressAs(player.destinationAddress, 'fail-once');

    const id = await requestWithdrawalId(player.client, player, {
      destinationAddress: player.destinationAddress,
    });

    expect(await waitForVerdict(id, 30_000)).toEqual(
      expect.objectContaining({ reviewRequired: false, screenerReviewRequired: false }),
    );
    await waitForCompleted(e2e, id);
    expect(screeningsOf(id)).toHaveLength(2);
    expect(payoutsFor(id)).toHaveLength(1);
  }, 45_000);

  it('a requested event delivered twice screens the withdrawal once', async () => {
    const player = await newFundedPlayer(e2e);
    const requested = {
      userId: player.userId,
      playerId: player.playerId,
      transactionId: randomUUID(),
      amount: '10',
      currency: player.currency,
      rail: 'crypto',
      network: 'TESTCHAIN',
      destinationAddress: player.destinationAddress,
      destinationTag: null,
    } as const;

    await publish('wallet.withdrawal.requested', requested);
    await waitForVerdict(requested.transactionId);
    await publish('wallet.withdrawal.requested', requested);
    await waitForHandled('tag/wallet.withdrawal.requested', requested.transactionId, 2);

    const control = await newFundedPlayer(e2e);
    const controlId = await requestWithdrawalId(control.client, control, {
      destinationAddress: control.destinationAddress,
    });
    await waitForVerdict(controlId);

    expect(screeningsOf(requested.transactionId)).toHaveLength(1);
    expect(await verdictsFor(requested.transactionId)).toHaveLength(1);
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
