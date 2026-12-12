import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { formatAmount, parseAmount } from '../money.js';
import { computeWinOutcome } from '../providers.js';
import { providerVariant } from '../variants.js';
import {
  adminHeaders,
  createTestApp,
  deterministicWinFor,
  driveSession,
  envelopePayloadOf,
  fetchApp,
  gamesOf,
  jsonOf,
  launchSession,
  nowSeconds,
  operatorHeaders,
  operatorQuery,
  operatorRequestPath,
  providerSecretFor,
  reportOf,
  setFaultsFor,
  settleSession,
  startReceiver,
  stringOf,
  USER_ID,
  type CallbackReceiver,
  type TestApplication,
} from './harness.js';

const variant = providerVariant('studio-a');

const parseResult = (currency: 'EUR' | 'USD' | 'BTC' | 'ETH', raw: string) => {
  const parsed = parseAmount(currency, raw);
  return parsed.status === 'ok' ? parsed.minor : parsed.status;
};

describe('money amounts', () => {
  it('parses fiat into minor units at two decimals', () => {
    expect(parseResult('EUR', '10.00')).toBe(1000n);
    expect(parseResult('EUR', '10.1')).toBe(1010n);
    expect(parseResult('EUR', '0')).toBe(0n);
    expect(parseResult('EUR', '10.001')).toBe('precision');
    expect(parseResult('EUR', '-1.00')).toBe('invalid');
    expect(parseResult('EUR', 'abc')).toBe('invalid');
  });

  it('parses crypto into minor units at eight decimals', () => {
    expect(parseResult('BTC', '0.12345678')).toBe(12345678n);
    expect(parseResult('BTC', '0.123456789')).toBe('precision');
    expect(parseResult('ETH', '1')).toBe(100000000n);
  });

  it('formats minor units back to the currency scale', () => {
    expect(formatAmount('EUR', 123456n)).toBe('1234.56');
    expect(formatAmount('BTC', 1n)).toBe('0.00000001');
    expect(formatAmount('EUR', -250n)).toBe('-2.50');
    expect(formatAmount('EUR', parseResult('EUR', '10.10') as bigint)).toBe('10.10');
  });
});

describe('deterministic game outcome', () => {
  const betMinor = parseResult('EUR', '10.00') as bigint;
  const outcome = computeWinOutcome({
    seed: 'test-seed',
    providerId: 'studio-a',
    externalRoundId: 'round-1',
    currency: 'EUR',
    betMinor,
    rtpScaled: 9500,
  });

  it('reproduces the same outcome for the same inputs', () => {
    const repeated = computeWinOutcome({
      seed: 'test-seed',
      providerId: 'studio-a',
      externalRoundId: 'round-1',
      currency: 'EUR',
      betMinor,
      rtpScaled: 9500,
    });
    expect(repeated).toEqual(outcome);
  });

  it('matches the recorded vector for the reference seed', () => {
    expect(outcome.winMinor).toBe(313n);
    expect(outcome.winAmount).toBe('3.13');
    expect(outcome.multiplier).toBe('0.313502');
  });

  it('changes with the external round id and stays inside the multiplier band', () => {
    const other = computeWinOutcome({
      seed: 'test-seed',
      providerId: 'studio-a',
      externalRoundId: 'round-2',
      currency: 'EUR',
      betMinor,
      rtpScaled: 9500,
    });
    expect(other.winAmount).not.toBe(outcome.winAmount);
    expect(Number(other.multiplier)).toBeLessThan(3);
    expect(Number(outcome.multiplier)).toBeGreaterThanOrEqual(0);
  });
});

describe('round state machine', () => {
  let receiver: CallbackReceiver;
  let test: TestApplication;

  beforeEach(async () => {
    receiver = await startReceiver();
    test = createTestApp(receiver);
  });

  afterEach(async () => {
    await test.application.flush();
    await receiver.close();
  });

  const app = () => test.application.app;

  it('reuses the same session for a repeated launch of one external round id', async () => {
    const first = await launchSession(test.application, variant, {
      externalRoundId: 'round-fixed',
    });
    const second = await launchSession(test.application, variant, {
      externalRoundId: 'round-fixed',
    });
    expect(first.token).not.toBe('');
    expect(second.token).toBe(first.token);
    expect(envelopePayloadOf(variant, second.body)['replayed']).toBe(true);
  });

  it('settles once with the deterministic outcome and replays it without callbacks', async () => {
    const session = await launchSession(test.application, variant);
    const expected = deterministicWinFor(
      test.application,
      variant,
      session.externalRoundId,
      100n,
      'EUR',
    );
    const first = await settleSession(test.application, variant, session);
    expect(first.status).toBe(200);
    const firstBody = await jsonOf(first);
    expect(stringOf(envelopePayloadOf(variant, firstBody), 'winAmount')).toBe(expected.winAmount);
    expect(envelopePayloadOf(variant, firstBody)['isFinal']).toBe(true);
    const second = await settleSession(test.application, variant, session);
    const secondBody = await jsonOf(second);
    expect(envelopePayloadOf(variant, secondBody)['replayed']).toBe(true);
    await test.application.flush();
    expect(receiver.packets).toHaveLength(0);
  });

  it('rejects a settlement amount that differs from the deterministic outcome', async () => {
    const session = await launchSession(test.application, variant);
    await settleSession(test.application, variant, session);
    const conflicting = await settleSession(test.application, variant, session, '9.99');
    expect(conflicting.status).toBe(409);
  });

  it('rejects an explicit non-final settlement', async () => {
    const session = await launchSession(test.application, variant);
    const rejected = await settleSession(test.application, variant, session, undefined, false);
    expect(rejected.status).toBe(422);
  });

  it('replays a push-recorded win when a pull settlement arrives', async () => {
    const session = await launchSession(test.application, variant);
    const driven = await driveSession(test.application, 'studio-a', session.token, 'win', {
      amount: '6.00',
    });
    expect(driven.status).toBe(200);
    const replayed = await settleSession(test.application, variant, session);
    expect(replayed.status).toBe(200);
    const payload = envelopePayloadOf(variant, await jsonOf(replayed));
    expect(payload['winAmount']).toBe('6.00');
    expect(payload['replayed']).toBe(true);
    const matching = await settleSession(test.application, variant, session, '6.00');
    expect(matching.status).toBe(200);
    const conflicting = await settleSession(test.application, variant, session, '7.00');
    expect(conflicting.status).toBe(409);
  });

  it('rejects a pull settlement on a round an admin closed without a win', async () => {
    const session = await launchSession(test.application, variant);
    const closed = await driveSession(test.application, 'studio-a', session.token, 'close');
    expect(closed.status).toBe(200);
    const settlement = await settleSession(test.application, variant, session);
    expect(settlement.status).toBe(409);
  });

  it('rejects an over-precise launch stake', async () => {
    const secret = providerSecretFor(test.application.config, variant);
    const headers = operatorHeaders(variant, secret, nowSeconds());
    const query = operatorQuery(variant, secret);
    const catalogue = await jsonOf(
      await fetchApp(
        test.application.app,
        'GET',
        operatorRequestPath(variant, variant.paths.catalogue, { ...query, limit: '1' }),
        { headers },
      ),
    );
    const gameId = stringOf(gamesOf(variant, catalogue)[0] ?? {}, 'gameId');
    const response = await fetchApp(
      test.application.app,
      'POST',
      operatorRequestPath(variant, variant.paths.launch, query, { gameId }),
      {
        headers,
        body: { userId: USER_ID, gameId, currency: 'EUR', amount: '1.005' },
      },
    );
    expect(response.status).toBe(422);
  });

  it('uses an explicit launch stake in the deterministic outcome', async () => {
    const session = await launchSession(test.application, variant, { amount: '5.00' });
    const expected = deterministicWinFor(
      test.application,
      variant,
      session.externalRoundId,
      500n,
      'EUR',
    );
    const settlement = await settleSession(test.application, variant, session);
    const body = await jsonOf(settlement);
    const payload = envelopePayloadOf(variant, body);
    expect(payload['betAmount']).toBe('5.00');
    expect(payload['winAmount']).toBe(expected.winAmount);
  });

  it('settles one round once under two concurrent settlements', async () => {
    const session = await launchSession(test.application, variant);
    const [first, second] = await Promise.all([
      settleSession(test.application, variant, session),
      settleSession(test.application, variant, session),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const flags = [(await jsonOf(first))['replayed'], (await jsonOf(second))['replayed']];
    expect(flags).toContain(false);
    expect(flags).toContain(true);
    const state = await jsonOf(
      await fetchApp(app(), 'GET', '/admin/state', { headers: adminHeaders() }),
    );
    const counters = state['counters'] as Record<string, unknown>;
    expect(counters['roundsSettled']).toBe(1);
    await test.application.flush();
    expect(receiver.packets).toHaveLength(0);
  });

  it('expires every session under the stale token fault', async () => {
    await setFaultsFor(test.application, 'studio-a', { staleToken: true });
    const session = await launchSession(test.application, variant);
    const play = await fetchApp(app(), 'GET', `/play?token=${session.token}`);
    expect(play.status).toBe(410);
    const unknown = await fetchApp(app(), 'GET', '/play?token=missing');
    expect(unknown.status).toBe(404);
  });

  it('rejects a currency outside the variant set and under the reject fault', async () => {
    const secret = providerSecretFor(test.config, variant);
    const headers = operatorHeaders(variant, secret, nowSeconds());
    const query = operatorQuery(variant, secret);
    const catalogue = await jsonOf(
      await fetchApp(app(), 'GET', operatorRequestPath(variant, variant.paths.catalogue, query), {
        headers,
      }),
    );
    const gameId = stringOf(gamesOf(variant, catalogue)[0] ?? {}, 'gameId');
    const launchPath = operatorRequestPath(variant, variant.paths.launch, query, { gameId });
    const unsupported = await fetchApp(app(), 'POST', launchPath, {
      headers,
      body: { userId: USER_ID, gameId, currency: 'JPY' },
    });
    expect(unsupported.status).toBe(422);
    await setFaultsFor(test.application, 'studio-a', { rejectCurrency: true });
    const rejected = await fetchApp(app(), 'POST', launchPath, {
      headers,
      body: { userId: USER_ID, gameId, currency: 'EUR' },
    });
    expect(rejected.status).toBe(422);
  });

  it('rejects over-precise amounts unless the fault tolerates them', async () => {
    const session = await launchSession(test.application, variant);
    const expected = deterministicWinFor(
      test.application,
      variant,
      session.externalRoundId,
      100n,
      'EUR',
    );
    const overPrecise = `${expected.winAmount}5`;
    const rejected = await settleSession(test.application, variant, session, overPrecise);
    expect(rejected.status).toBe(422);
    await setFaultsFor(test.application, 'studio-a', { badAmountPrecision: true });
    const tolerated = await settleSession(test.application, variant, session, overPrecise);
    expect(tolerated.status).toBe(200);
    const body = await jsonOf(tolerated);
    expect(stringOf(envelopePayloadOf(variant, body), 'winAmount')).toBe(expected.winAmount);
  });

  it('guards the operator surface and the admin surface', async () => {
    const anonymous = await fetchApp(
      app(),
      'GET',
      operatorRequestPath(variant, variant.paths.catalogue, {}),
    );
    expect(anonymous.status).toBe(401);
    const wrongKey = await fetchApp(
      app(),
      'GET',
      operatorRequestPath(variant, variant.paths.catalogue, {}),
      { headers: { 'x-api-key': 'wrong' } },
    );
    expect(wrongKey.status).toBe(401);
    const noAdmin = await fetchApp(app(), 'GET', '/admin/state');
    expect(noAdmin.status).toBe(401);
    const admin = await fetchApp(app(), 'GET', '/admin/state', { headers: adminHeaders() });
    expect(admin.status).toBe(200);
  });

  it('reports bet, win and ggr totals from recorded rounds', async () => {
    const session = await launchSession(test.application, variant);
    const expected = deterministicWinFor(
      test.application,
      variant,
      session.externalRoundId,
      100n,
      'EUR',
    );
    await settleSession(test.application, variant, session);
    const report = await reportOf(test.application, variant, session);
    expect(report.status).toBe(200);
    const body = await jsonOf(report);
    const totals = envelopePayloadOf(variant, body)['totals'];
    expect(Array.isArray(totals)).toBe(true);
    const first = (totals as Record<string, unknown>[])[0] ?? {};
    expect(first['currency']).toBe('EUR');
    expect(first['bet']).toBe('1.00');
    expect(first['win']).toBe(expected.winAmount);
    expect(first['ggr']).toBe(formatAmount('EUR', 100n - expected.winMinor));
  });

  it('drives bet, win and reverse callbacks through the admin surface', async () => {
    const session = await launchSession(test.application, variant);
    const bet = await driveSession(test.application, 'studio-a', session.token, 'bet', {
      amount: '4.00',
    });
    expect(bet.status).toBe(200);
    const replayedBet = await driveSession(test.application, 'studio-a', session.token, 'bet');
    expect(envelopePayloadOf(variant, await jsonOf(replayedBet))['replayed']).toBe(true);
    const win = await driveSession(test.application, 'studio-a', session.token, 'win', {
      amount: '6.00',
      isFinal: false,
    });
    expect(win.status).toBe(200);
    const rollback = await driveSession(test.application, 'studio-a', session.token, 'rollback');
    expect(rollback.status).toBe(200);
    const rolledBack = (await jsonOf(rollback))['round'] as Record<string, unknown>;
    expect(rolledBack['status']).toBe('bet');
    expect(rolledBack['winDelivered']).toBe(false);
    expect(rolledBack['winAmount']).toBeNull();
    const rewin = await driveSession(test.application, 'studio-a', session.token, 'win');
    expect(rewin.status).toBe(200);
    await test.application.flush();
    const operations = receiver.packets
      .filter((packet) => packet.provider === 'studio-a')
      .map((packet) =>
        stringOf(JSON.parse(packet.body) as Record<string, unknown>, 'providerRefId'),
      );
    expect(operations).toEqual([
      `${session.externalRoundId}:bet`,
      `${session.externalRoundId}:win`,
      `${session.externalRoundId}:reverse`,
      `${session.externalRoundId}:win`,
    ]);
  });
});

describe('bounded stores', () => {
  it('evicts the oldest session and round beyond MOCK_MAX_ROUNDS', async () => {
    const receiver = await startReceiver();
    const test = createTestApp(receiver, { MOCK_MAX_ROUNDS: '2' });
    try {
      const sessions = [];
      for (let index = 0; index < 4; index += 1) {
        sessions.push(await launchSession(test.application, variant));
      }
      const state = await jsonOf(
        await fetchApp(test.application.app, 'GET', '/admin/state', { headers: adminHeaders() }),
      );
      const counters = state['counters'] as Record<string, unknown>;
      expect(state['sessions']).toBe(2);
      expect(state['rounds']).toBe(2);
      expect(counters['sessionsEvicted']).toBe(2);
      expect(counters['roundsEvicted']).toBe(2);
      const oldest = sessions[0];
      const newest = sessions[3];
      expect(oldest).toBeDefined();
      expect(newest).toBeDefined();
      if (oldest === undefined || newest === undefined) {
        return;
      }
      const evicted = await settleSession(test.application, variant, oldest);
      expect(evicted.status).toBe(404);
      const kept = await settleSession(test.application, variant, newest);
      expect(kept.status).toBe(200);
    } finally {
      await receiver.close();
    }
  });
});

describe('production guard', () => {
  it('refuses a production boot without MOCK_ALLOW_PROD', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/production/);
  });

  it('allows a production boot when MOCK_ALLOW_PROD is set', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      MOCK_ALLOW_PROD: 'true',
      MOCK_STUDIO_A_SECRET: 'prod-secret',
    });
    expect(config.providerSecrets['studio-a']).toBe('prod-secret');
    expect(config.providerSecrets['studio-b']).toBe('mock-secret-studio-b');
  });
});

describe('admin reset routes', () => {
  it('resets one provider through the provider reset route', async () => {
    const receiver = await startReceiver();
    const test = createTestApp(receiver);
    try {
      await setFaultsFor(test.application, 'studio-a', { failCatalogue: true });
      await setFaultsFor(test.application, 'studio-b', { failCatalogue: true, latencyMs: 10 });
      const reset = await fetchApp(
        test.application.app,
        'POST',
        '/admin/providers/studio-b/reset',
        {
          headers: adminHeaders(),
        },
      );
      expect(reset.status).toBe(200);
      const faults = (await jsonOf(reset))['faults'] as Record<string, unknown>;
      expect(faults['failCatalogue']).toBe(false);
      expect(faults['latencyMs']).toBe(0);
      const overview = await jsonOf(
        await fetchApp(test.application.app, 'GET', '/admin/providers', {
          headers: adminHeaders(),
        }),
      );
      const providers = overview['providers'] as Record<string, unknown>[];
      expect(providers).toHaveLength(10);
      const studioAFaults = providers.find((provider) => provider['id'] === 'studio-a')?.[
        'faults'
      ] as Record<string, unknown> | undefined;
      expect(studioAFaults?.['failCatalogue']).toBe(true);
    } finally {
      await receiver.close();
    }
  });

  it('rejects an unknown provider on the reset route', async () => {
    const receiver = await startReceiver();
    const test = createTestApp(receiver);
    try {
      const reset = await fetchApp(
        test.application.app,
        'POST',
        '/admin/providers/studio-z/reset',
        {
          headers: adminHeaders(),
        },
      );
      expect(reset.status).toBe(404);
    } finally {
      await receiver.close();
    }
  });
});
