import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BONUS_GRANTS } from '@openora/core/contracts';
import { rgFlag } from '@openora/core/compliance/schema';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import { DRIZZLE } from '@openora/core/server';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  eventually,
  readJson,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

const PASSWORD = 'Self-excluded-login-9';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const activeLoginFlags = (userId: string) =>
  e2e.app.container
    .get(DRIZZLE)
    .db.select()
    .from(rgFlag)
    .where(
      and(
        eq(rgFlag.userId, userId),
        eq(rgFlag.flagType, 'self_excluded_login'),
        eq(rgFlag.status, 'active'),
      ),
    );

async function grantActiveBonus(userId: string) {
  const outcome = await e2e.app.container.get(DRIZZLE).db.transaction((tx) =>
    e2e.app.container.get(BONUS_GRANTS).grant(tx, {
      userId,
      currency: 'USD',
      amount: '5',
      source: 'deposit',
      sourceRef: randomUUID(),
      actor: { type: 'system' },
    }),
  );
  if (!outcome.ok) {
    throw new Error(`bonus grant refused: ${outcome.reason}`);
  }
  return outcome.grantId;
}

describe('a self-excluded player who tries to sign in', () => {
  it('is refused with RG_BLOCKED and raises one self_excluded_login flag', async () => {
    const email = `self-excluded-${randomUUID()}@example.test`;
    const player = await registerAndMaterializePlayer(e2e.app, { email, password: PASSWORD });
    const grantId = await grantActiveBonus(player.userId);
    const excluded = await admin.post(`/compliance/players/${player.userId}/self-exclusion`, {
      isPermanent: true,
      reason: 'player request',
      confirm: true,
    });
    expect(excluded.status, await excluded.clone().text()).toBe(200);

    const login = await e2e.app.app.request('/identity/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(login.status).toBe(403);
    expect(await readJson(login)).toMatchObject({ data: { code: 'RG_BLOCKED' } });

    await eventually(async () => (await activeLoginFlags(player.userId)).length === 1);
    const [flag] = await activeLoginFlags(player.userId);
    expect(flag?.detail).toMatchObject({
      trigger: 'rg.exclusion.login_blocked',
      kind: 'self_exclusion',
    });

    await eventually(async () => {
      const [grant] = await e2e.app.container
        .get(DRIZZLE)
        .db.select({ status: promoGrant.status })
        .from(promoGrant)
        .where(eq(promoGrant.id, grantId));
      return grant?.status === 'forfeited';
    });
    const [forfeited] = await e2e.app.container
      .get(DRIZZLE)
      .db.select({ forfeitReason: promoGrant.forfeitReason })
      .from(promoGrant)
      .where(eq(promoGrant.id, grantId));
    expect(forfeited?.forfeitReason).toBe('self_exclusion');
  });
});
