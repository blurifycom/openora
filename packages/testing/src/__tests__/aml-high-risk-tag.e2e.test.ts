import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, isNull, like, sql } from 'drizzle-orm';
import { DRIZZLE, EVENT_BUS, eventOutbox, processedEvents } from '@openora/core/server';
import { JOB_QUEUE, queue, type DomainEventPayload } from '@openora/core/contracts';
import { playerTag, tag } from '@openora/core/pam/schema/tag';
import {
  bootWalletE2e,
  closeWalletE2e,
  newFundedPlayer,
  requestWithdrawalId,
  waitForAudit,
  waitForCompleted,
  type WalletE2e,
} from './support/wallet.js';
import { assignTag, newPlayer } from '../index.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([
    {
      id: 'testing-withdrawal-adapter',
      path: fileURLToPath(new URL('./support/test-withdrawal-adapter-plugin.ts', import.meta.url)),
    },
  ]);
}, 60_000);

afterAll(() => closeWalletE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

type AmlHit = DomainEventPayload<'compliance.aml.high_risk_detected'>;

const amlHit = (player: { userId: string; playerId: string }, overrides: Partial<AmlHit> = {}) => ({
  userId: player.userId,
  playerId: player.playerId,
  referenceId: `transfer-${randomUUID()}`,
  source: 'screening-provider',
  riskScore: '8.75',
  category: 'sanctions',
  ...overrides,
});

const publishAmlHit = (payload: AmlHit) =>
  db().transaction((tx) =>
    e2e.app.container
      .get(EVENT_BUS)
      .emitInTransaction(tx, 'compliance.aml.high_risk_detected', payload),
  );

const waitForTagHandled = (referenceId: string) =>
  vi.waitFor(
    async () => {
      const handled = await db()
        .select({ eventId: processedEvents.eventId })
        .from(processedEvents)
        .innerJoin(eventOutbox, eq(eventOutbox.eventId, processedEvents.eventId))
        .where(
          and(
            like(processedEvents.consumer, '%tag/compliance.aml.high_risk_detected'),
            sql`${eventOutbox.payload}->>'referenceId' = ${referenceId}`,
          ),
        );
      expect(handled).toHaveLength(1);
    },
    { timeout: 10_000, interval: 100 },
  );

const highRiskAssignments = (playerId: string) =>
  db()
    .select({
      removedAt: playerTag.removedAt,
      assignReason: playerTag.assignReason,
      assignMetadata: playerTag.assignMetadata,
    })
    .from(playerTag)
    .innerJoin(tag, eq(tag.id, playerTag.tagId))
    .where(and(eq(playerTag.playerId, playerId), eq(tag.key, 'high_risk')));

const waitForHighRisk = (playerId: string, assignments: number, active: boolean) =>
  vi.waitFor(
    async () => {
      const rows = await highRiskAssignments(playerId);
      const activeRow = rows.find((row) => row.removedAt === null);
      if (rows.length !== assignments || Boolean(activeRow) !== active) {
        throw new Error(`high_risk on ${playerId}: ${rows.length} rows, active ${!!activeRow}`);
      }
      return rows;
    },
    { timeout: 10_000, interval: 100 },
  );

const setHighRiskRule = (rule: { isEnabled: boolean; thresholdCount: number | null }) =>
  e2e.admin.put('/tag-rule/high_risk', {
    tagKey: 'high_risk',
    isEnabled: rule.isEnabled,
    threshold: null,
    thresholdDays: rule.thresholdCount === null ? null : 1,
    thresholdCount: rule.thresholdCount,
  });

const setRecentDepositorRule = (isEnabled: boolean) =>
  e2e.admin.put('/tag-rule/recent_depositor', {
    tagKey: 'recent_depositor',
    isEnabled,
    threshold: null,
    thresholdDays: 1,
    thresholdCount: null,
  });

const waitForRecentDepositorRemoved = (playerId: string) =>
  vi.waitFor(
    async () => {
      const active = await db()
        .select({ id: playerTag.id })
        .from(playerTag)
        .innerJoin(tag, eq(tag.id, playerTag.tagId))
        .where(
          and(
            eq(playerTag.playerId, playerId),
            eq(tag.key, 'recent_depositor'),
            isNull(playerTag.removedAt),
          ),
        );
      expect(active).toEqual([]);
    },
    { timeout: 15_000, interval: 100 },
  );

const removeHighRisk = (playerId: string) =>
  e2e.admin.request(`/player/${playerId}/player-tag/high_risk`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      removalActor: 'manual',
      removalActorUserId: null,
      removalReason: 'cleared after review',
    }),
  });

describe('AML high-risk transfer reported by a consumer', () => {
  it('tags the player high_risk with an audited reason while the high_risk rule is off', async () => {
    const player = await newFundedPlayer(e2e);
    const hit = amlHit(player);

    await publishAmlHit(hit);

    const [assigned] = await waitForHighRisk(player.playerId, 1, true);
    expect(assigned?.assignReason).toBe(
      'AML screening flagged a high-risk transfer (score 8.75, category sanctions)',
    );
    expect(assigned?.assignMetadata).toEqual({
      amountBreach: null,
      countBreach: null,
      amlScreening: {
        source: 'screening-provider',
        referenceId: hit.referenceId,
        riskScore: '8.75',
        category: 'sanctions',
      },
    });
    expect(await waitForAudit(e2e, 'tag.player.assigned', player.playerId)).toEqual([
      expect.objectContaining({
        actorType: 'system',
        after: expect.objectContaining({ tagKey: 'high_risk', reason: assigned?.assignReason }),
      }),
    ]);
    expect(await waitForAudit(e2e, 'compliance.aml.high_risk_detected', player.userId)).toEqual([
      expect.objectContaining({
        actorType: 'system',
        resourceType: 'user',
        after: {
          playerId: player.playerId,
          referenceId: hit.referenceId,
          source: 'screening-provider',
          riskScore: '8.75',
          category: 'sanctions',
        },
      }),
    ]);
  });

  it('a repeated hit while tagged keeps the first assignment, and a hit after an admin removal tags again', async () => {
    const player = await newFundedPlayer(e2e);
    const first = amlHit(player, { playerId: null, riskScore: null, category: null });
    await publishAmlHit(first);
    await waitForHighRisk(player.playerId, 1, true);

    const repeat = amlHit(player);
    await publishAmlHit(repeat);
    await waitForTagHandled(repeat.referenceId);

    expect(await highRiskAssignments(player.playerId)).toEqual([
      expect.objectContaining({
        removedAt: null,
        assignMetadata: expect.objectContaining({
          amlScreening: expect.objectContaining({ referenceId: first.referenceId }),
        }),
      }),
    ]);
    expect(await waitForAudit(e2e, 'tag.player.assigned', player.playerId)).toHaveLength(1);

    const removed = await removeHighRisk(player.playerId);
    expect(removed.status).toBe(200);
    await publishAmlHit(amlHit(player));

    const rows = await waitForHighRisk(player.playerId, 2, true);
    expect(rows.filter((row) => row.removedAt === null)).toHaveLength(1);
  });

  it("a hit naming a player that is not its user's tags nobody", async () => {
    const player = await newFundedPlayer(e2e);
    const other = await newFundedPlayer(e2e);
    const sentinel = await newFundedPlayer(e2e);

    await publishAmlHit(amlHit(player, { playerId: other.playerId }));
    await waitForAudit(e2e, 'compliance.aml.high_risk_detected', player.userId);
    const after = amlHit(sentinel);
    await publishAmlHit(after);
    await waitForTagHandled(after.referenceId);

    expect(await highRiskAssignments(player.playerId)).toEqual([]);
    expect(await highRiskAssignments(other.playerId)).toEqual([]);
  });

  it('the daily resweep keeps an AML tag and still removes one a withdrawal count alone assigned', async () => {
    expect((await setHighRiskRule({ isEnabled: true, thresholdCount: 1 })).status).toBe(200);
    try {
      const counted = await newFundedPlayer(e2e);
      const countedThenFlagged = await newFundedPlayer(e2e);
      const flagged = await newFundedPlayer(e2e);
      for (const player of [counted, countedThenFlagged]) {
        const id = await requestWithdrawalId(player.client, player, {
          destinationAddress: player.destinationAddress,
        });
        expect((await e2e.admin.post(`/wallet/withdrawals/${id}/approve`)).status).toBe(200);
        await waitForCompleted(e2e, id);
        const [countAssigned] = await waitForHighRisk(player.playerId, 1, true);
        expect(countAssigned?.assignMetadata).toEqual(
          expect.objectContaining({ amountBreach: null, countBreach: expect.anything() }),
        );
      }
      const lateHit = amlHit(countedThenFlagged);
      await publishAmlHit(lateHit);
      await waitForTagHandled(lateHit.referenceId);
      const [merged] = await highRiskAssignments(countedThenFlagged.playerId);
      expect(merged?.assignMetadata).toEqual(
        expect.objectContaining({
          countBreach: expect.anything(),
          amlScreening: expect.objectContaining({ referenceId: lateHit.referenceId }),
        }),
      );
      await publishAmlHit(amlHit(flagged));
      await waitForHighRisk(flagged.playerId, 1, true);

      const sentinel = await newPlayer(e2e.app, 'resweep-sentinel');
      expect((await setRecentDepositorRule(true)).status).toBe(200);
      await assignTag(e2e.admin, sentinel.playerId, 'recent_depositor');
      expect((await setHighRiskRule({ isEnabled: true, thresholdCount: 5 })).status).toBe(200);
      await e2e.app.container.get(JOB_QUEUE).enqueue(queue('tag.daily-evaluation'), {});
      await waitForRecentDepositorRemoved(sentinel.playerId);

      expect(await highRiskAssignments(counted.playerId)).toEqual([
        expect.objectContaining({ removedAt: expect.any(Date) }),
      ]);
      for (const kept of [countedThenFlagged, flagged]) {
        expect(await highRiskAssignments(kept.playerId)).toEqual([
          expect.objectContaining({ removedAt: null }),
        ]);
      }
    } finally {
      await setRecentDepositorRule(false);
      await setHighRiskRule({ isEnabled: false, thresholdCount: null });
    }
  });
});
