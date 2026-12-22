import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '@openora/core/audit/schema';
import { DRIZZLE, loadExtensions, withAdvisoryXactLock } from '@openora/core/server';
import { waitForAdvisoryLockWaiter } from '@openora/core/testing';
import { player } from '@openora/core/pam/schema/profile';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  eventually,
  flushAudit,
  registerAndMaterializePlayer,
  type E2e,
} from '../index.js';
import {
  kycAdapterState,
  signTestKycWebhook,
  TEST_KYC_SIGNATURE_HEADER,
} from '../test-kyc-adapter-plugin.js';

const UNDERAGE = `${new Date().getUTCFullYear() - 10}-01-01`;
const SUBMISSION = {
  tier: 'basic',
  documents: [{ type: 'passport', frontUrl: 'https://kyc.e2e.test/front.png' }],
};

let e2e: E2e;
const db = () => e2e.app.container.get(DRIZZLE).db;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-kyc-adapter',
        path: fileURLToPath(new URL('../test-kyc-adapter-plugin.ts', import.meta.url)),
      },
    ],
  });
});

beforeEach(() => {
  kycAdapterState.reset();
});

afterAll(async () => {
  await closeE2e(e2e);
});

const newPlayer = () =>
  registerAndMaterializePlayer(e2e.app, { email: `kyc-claim-${randomUUID()}@e2e.test` });

function holdVendor() {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const called = new Promise<void>((markCalled) => {
    kycAdapterState.beforeAnswer = () => {
      calls += 1;
      if (calls === 1) {
        markCalled();
        return released;
      }
      return Promise.resolve();
    };
  });
  return { called, release, calls: () => calls };
}

const accountStatus = async (userId: string) => {
  const [row] = await db().select().from(player).where(eq(player.userId, userId));
  return row;
};

it('rejects a submission without a session', async () => {
  const res = await e2e.app.app.request('/compliance/kyc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(SUBMISSION),
  });
  expect(res.status).toBe(401);
});

it('answers 404 to a submission of an account without a player', async () => {
  const account = await newPlayer();
  await db().delete(player).where(eq(player.userId, account.userId));
  const res = await account.client.post('/compliance/kyc', SUBMISSION);
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ code: 'NOT_FOUND' });
});

it('calls the vendor once for a double submit and does not block another player', async () => {
  const first = await newPlayer();
  const other = await newPlayer();
  const vendor = holdVendor();
  const held = first.client.post('/compliance/kyc', SUBMISSION);
  await vendor.called;
  try {
    expect((await first.client.post('/compliance/kyc', SUBMISSION)).status).toBe(409);
    expect(vendor.calls()).toBe(1);
    expect((await other.client.post('/compliance/kyc', SUBMISSION)).status).toBe(200);
    expect(vendor.calls()).toBe(2);
  } finally {
    vendor.release();
  }
  expect((await held).status).toBe(200);
});

it('frees the claim when the vendor fails', async () => {
  const account = await newPlayer();
  kycAdapterState.beforeAnswer = () => Promise.reject(new Error('vendor down'));
  const failed = await account.client.post('/compliance/kyc', SUBMISSION);
  expect(failed.status).toBeGreaterThanOrEqual(500);
  kycAdapterState.reset();
  const retry = await account.client.post('/compliance/kyc', SUBMISSION);
  expect(retry.status).toBe(200);
});

it('rejects and suspends on an underage submission, ending the session', async () => {
  const account = await newPlayer();
  kycAdapterState.result = { status: 'approved', dateOfBirth: UNDERAGE };
  expect((await account.client.post('/compliance/kyc', SUBMISSION)).status).toBe(200);
  await eventually(async () => (await account.client.get('/compliance/kyc/me')).status === 401);
  const row = await accountStatus(account.userId);
  expect(row?.kycStatus).toBe('rejected');
});

async function landUnderageWhileWaiting(
  account: Awaited<ReturnType<typeof newPlayer>>,
  request: () => Promise<Response>,
) {
  const { answer } = await db().transaction((trx) =>
    withAdvisoryXactLock(trx, `kyc-submit:${account.userId}:basic`, async () => {
      const answer = request();
      await waitForAdvisoryLockWaiter({ drizzle: e2e.app.container.get(DRIZZLE) });
      kycAdapterState.result = { status: 'approved', dateOfBirth: UNDERAGE };
      const landed = await account.client.post('/compliance/kyc', {
        ...SUBMISSION,
        tier: 'advanced',
      });
      expect(landed.status).toBe(200);
      return { answer };
    }),
  );
  return answer;
}

it('refuses a staff approval that waited while an underage decision landed', async () => {
  const admin = await asAdmin(e2e.app.app);
  const account = await newPlayer();
  const statusBefore = (await accountStatus(account.userId))?.kycStatus;
  const path = `/compliance/players/${account.userId}/kyc/override`;

  const res = await landUnderageWhileWaiting(account, () =>
    admin.post(path, { tier: 'basic', status: 'approved', reason: 'documents seen' }),
  );

  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ code: 'CONFLICT' });
  expect((await accountStatus(account.userId))?.kycStatus).toBe(statusBefore);
  await flushAudit(e2e.app);
  const refusals = await db()
    .select({ after: auditLog.after, actorId: auditLog.actorId })
    .from(auditLog)
    .where(and(eq(auditLog.resourceId, account.userId), eq(auditLog.result, 'failure')));
  expect(refusals).toMatchObject([{ after: { errorCode: 'CONFLICT' } }]);
});

it('approves the other players of a bulk approval that waited on an underage one', async () => {
  const admin = await asAdmin(e2e.app.app);
  const account = await newPlayer();
  const other = await newPlayer();
  const statusBefore = (await accountStatus(account.userId))?.kycStatus;

  const res = await landUnderageWhileWaiting(account, () =>
    admin.post('/compliance/kyc/bulk-approve', {
      userIds: [account.userId, other.userId],
      tier: 'basic',
      reason: 'documents seen',
    }),
  );

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    results: [
      { userId: account.userId, success: false },
      { userId: other.userId, success: true, error: null },
    ],
  });
  expect((await accountStatus(account.userId))?.kycStatus).toBe(statusBefore);
  expect((await accountStatus(other.userId))?.kycStatus).toBe('approved');
});

it('keeps a staff approval when the webhook of the older session rejects', async () => {
  const admin = await asAdmin(e2e.app.app);
  const account = await newPlayer();
  kycAdapterState.result = { status: 'pending' };
  expect((await account.client.post('/compliance/kyc', SUBMISSION)).status).toBe(200);
  const approved = await admin.post(`/compliance/players/${account.userId}/kyc/override`, {
    tier: 'basic',
    status: 'approved',
    reason: 'documents seen',
  });
  expect(approved.status).toBe(200);

  kycAdapterState.result = { status: 'rejected' };
  const rawBody = JSON.stringify({
    referenceId: `e2e-${account.userId}-basic`,
    status: 'rejected',
  });
  const webhook = await e2e.app.app.request('/compliance/kyc/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [TEST_KYC_SIGNATURE_HEADER]: signTestKycWebhook(rawBody),
    },
    body: rawBody,
  });
  expect(webhook.status).toBe(200);

  await eventually(async () => {
    await flushAudit(e2e.app);
    const recorded = await db()
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceId, account.playerId),
          eq(auditLog.action, 'compliance.kyc.decision_not_applied'),
        ),
      );
    return recorded.length === 1;
  });
  expect((await accountStatus(account.userId))?.kycStatus).toBe('approved');
});
