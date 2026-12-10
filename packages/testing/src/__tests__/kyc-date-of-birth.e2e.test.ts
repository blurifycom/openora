import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { DRIZZLE, eventOutbox, loadExtensions } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import type { KycResult } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';
import {
  kycAdapterState,
  signTestKycWebhook,
  TEST_KYC_SIGNATURE_HEADER,
} from '../test-kyc-adapter-plugin.js';

const VERIFIED = '1990-05-17';
const OTHER = '1988-02-03';

const kycAdapterPlugin = {
  id: 'testing-kyc-adapter',
  path: fileURLToPath(new URL('../test-kyc-adapter-plugin.ts', import.meta.url)),
};

const DOCUMENTS = [{ type: 'passport', frontUrl: 'https://kyc.e2e.test/front.png' }];

let e2e: E2e;
let admin: TestClient;
const state = kycAdapterState;
const db = () => e2e.app.container.get(DRIZZLE).db;

beforeAll(async () => {
  e2e = await bootE2e({ plugins: [...(await loadExtensions()), kycAdapterPlugin] });
  admin = await asAdmin(e2e.app.app);
});

beforeEach(() => {
  state.reset();
});

afterAll(async () => {
  await closeE2e(e2e);
});

const newPlayer = () =>
  registerAndMaterializePlayer(e2e.app, { email: `kyc-dob-${randomUUID()}@e2e.test` });

type Player = Awaited<ReturnType<typeof newPlayer>>;

const submitKyc = async (account: Player, tier: 'basic' | 'advanced' = 'basic') => {
  const res = await account.client.post('/compliance/kyc', { tier, documents: DOCUMENTS });
  expect(res.status).toBe(200);
};

const declare = async (account: Player, dateOfBirth: string) => {
  expect((await account.client.patch('/profile', { dateOfBirth })).status).toBe(200);
};

const deliverKycWebhook = (decision: KycResult, signature?: string) => {
  const rawBody = JSON.stringify(decision);
  return e2e.app.app.request('/compliance/kyc/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [TEST_KYC_SIGNATURE_HEADER]: signature ?? signTestKycWebhook(rawBody),
    },
    body: rawBody,
  });
};

const declaredDateOfBirth = async (userId: string) => {
  const [row] = await db()
    .select({ dateOfBirth: player.dateOfBirth })
    .from(player)
    .where(eq(player.userId, userId));
  return row?.dateOfBirth ?? null;
};

const outboxTopics = async (userId: string) => {
  const rows = await db()
    .select({ topic: eventOutbox.topic })
    .from(eventOutbox)
    .where(
      and(
        sql`${eventOutbox.topic} like 'compliance.kyc.%_detected'`,
        sql`${eventOutbox.payload}->>'userId' = ${userId}`,
      ),
    );
  return rows.map((row) => row.topic);
};

const systemProfileAudits = async (playerId: string) => {
  await flushAudit(e2e.app);
  return db()
    .select({
      before: auditLog.before,
      after: auditLog.after,
      correlationId: auditLog.correlationId,
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.resourceId, playerId),
        eq(auditLog.action, 'player.profile.updated'),
        eq(auditLog.actorType, 'system'),
      ),
    );
};

const waitForPlayerLockWait = () =>
  vi.waitFor(
    async () => {
      const { rows } = await db().execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_stat_activity
            where datname = current_database()
              and wait_event_type = 'Lock'
              and query ilike '%"player"%'`,
      );
      expect(rows[0]?.waiting).toBe(1);
    },
    { timeout: 10_000, interval: 20 },
  );

describe('a verified date of birth on a KYC decision', () => {
  it('fills an empty declared date once, audited, and never counts it as a mismatch', async () => {
    const account = await newPlayer();
    state.result = { status: 'approved', dateOfBirth: VERIFIED };

    await submitKyc(account);
    await submitKyc(account);

    expect(await declaredDateOfBirth(account.userId)).toBe(VERIFIED);
    expect(await outboxTopics(account.userId)).toEqual([]);
    expect(await systemProfileAudits(account.playerId)).toEqual([
      {
        before: { dateOfBirth: null },
        after: { dateOfBirth: VERIFIED },
        correlationId: `e2e-${account.userId}-basic`,
      },
    ]);
  });

  it('accepts a declared date equal to the verified one without a signal or a write', async () => {
    const account = await newPlayer();
    await declare(account, VERIFIED);
    state.result = { status: 'approved', dateOfBirth: VERIFIED };

    await submitKyc(account);

    expect(await declaredDateOfBirth(account.userId)).toBe(VERIFIED);
    expect(await outboxTopics(account.userId)).toEqual([]);
    expect(await systemProfileAudits(account.playerId)).toEqual([]);
  });

  it('keeps a different declared date and reports the mismatch', async () => {
    const account = await newPlayer();
    await declare(account, OTHER);
    state.result = { status: 'approved', dateOfBirth: VERIFIED };

    await submitKyc(account);

    expect(await declaredDateOfBirth(account.userId)).toBe(OTHER);
    expect(await outboxTopics(account.userId)).toEqual(['compliance.kyc.dob_mismatch_detected']);
    expect(await systemProfileAudits(account.playerId)).toEqual([]);
  });

  it('writes no date for an underage player and reports the underage signal', async () => {
    const account = await newPlayer();
    state.result = { status: 'approved', dateOfBirth: new Date().toISOString().slice(0, 10) };

    await submitKyc(account);

    expect(await declaredDateOfBirth(account.userId)).toBeNull();
    expect(await outboxTopics(account.userId)).toEqual(['compliance.kyc.underage_detected']);
  });

  it('writes no date from a decision that is not an approval', async () => {
    const account = await newPlayer();
    state.result = {
      status: 'approved',
      dateOfBirth: VERIFIED,
      checks: [{ step: 'document', status: 'declined' }],
    };

    await submitKyc(account);

    expect(await declaredDateOfBirth(account.userId)).toBeNull();
    expect(await outboxTopics(account.userId)).toEqual([]);
  });

  it('writes no date from an advanced approval while staff hold the basic check rejected', async () => {
    const account = await newPlayer();
    await submitKyc(account);
    const rejected = await admin.post(`/compliance/players/${account.userId}/kyc/override`, {
      tier: 'basic',
      status: 'rejected',
      reason: 'document does not match the player',
    });
    expect(rejected.status).toBe(200);
    state.result = { status: 'approved', dateOfBirth: VERIFIED };

    await submitKyc(account, 'advanced');

    expect(await declaredDateOfBirth(account.userId)).toBeNull();
    expect(await systemProfileAudits(account.playerId)).toEqual([]);
  });

  it('never overwrites a date the player declares while the decision waits on the profile row', async () => {
    const account = await newPlayer();
    await submitKyc(account);
    state.result = { status: 'approved', dateOfBirth: VERIFIED };
    let releaseDeclaration = () => {};
    const release = new Promise<void>((resolve) => {
      releaseDeclaration = resolve;
    });
    let markDeclared = () => {};
    const declared = new Promise<void>((resolve) => {
      markDeclared = resolve;
    });
    const declaration = db().transaction(async (tx) => {
      await tx.update(player).set({ dateOfBirth: OTHER }).where(eq(player.userId, account.userId));
      markDeclared();
      await release;
    });
    await declared;

    const decision = submitKyc(account, 'advanced');
    await waitForPlayerLockWait();
    releaseDeclaration();
    await declaration;
    await decision;

    expect(await declaredDateOfBirth(account.userId)).toBe(OTHER);
    expect(await outboxTopics(account.userId)).toEqual(['compliance.kyc.dob_mismatch_detected']);
    expect(await systemProfileAudits(account.playerId)).toEqual([]);
  });

  it('fills an empty declared date when a vendor webhook confirms an approval with the date', async () => {
    const account = await newPlayer();
    await submitKyc(account);
    expect(await declaredDateOfBirth(account.userId)).toBeNull();
    const referenceId = `e2e-${account.userId}-basic`;
    state.result = { status: 'approved', dateOfBirth: VERIFIED };

    const res = await deliverKycWebhook({ referenceId, status: 'approved', tier: 'basic' });

    expect(res.status).toBe(200);
    await vi.waitFor(async () => expect(await declaredDateOfBirth(account.userId)).toBe(VERIFIED), {
      timeout: 10_000,
      interval: 50,
    });
    expect(await outboxTopics(account.userId)).toEqual([]);
    expect(await systemProfileAudits(account.playerId)).toEqual([
      {
        before: { dateOfBirth: null },
        after: { dateOfBirth: VERIFIED },
        correlationId: referenceId,
      },
    ]);
  });

  it('refuses a vendor webhook with a forged signature before any date is written', async () => {
    const account = await newPlayer();
    await submitKyc(account);
    state.result = { status: 'approved', dateOfBirth: VERIFIED };

    const res = await deliverKycWebhook(
      { referenceId: `e2e-${account.userId}-basic`, status: 'approved', tier: 'basic' },
      signTestKycWebhook('another body'),
    );

    expect(res.status).toBe(401);
    expect(await declaredDateOfBirth(account.userId)).toBeNull();
  });
});
