import { LedgerV1BetArgsSchema, LedgerV1WinArgsSchema } from '@openora/core/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultStakeMinor } from '../money.js';
import { PROVIDER_VARIANTS, providerVariant } from '../variants.js';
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
  operatorRequestPath,
  providerSecretFor,
  reportOf,
  setFaultsFor,
  settleSession,
  startReceiver,
  verifyReferenceCallback,
  type CallbackReceiver,
  type LaunchedSession,
  type TestApplication,
} from './harness.js';

let receiver: CallbackReceiver;
let test: TestApplication;

beforeAll(async () => {
  receiver = await startReceiver();
  test = createTestApp(receiver);
});

afterAll(async () => {
  await test.application.flush();
  await receiver.close();
});

const app = () => test.application.app;

describe('ten vendor variants end to end', () => {
  const pullSessions = new Map<string, LaunchedSession>();
  const pushSessions = new Map<string, LaunchedSession>();

  it('serves catalogue, launch, settlement and report for each variant', async () => {
    for (const variant of PROVIDER_VARIANTS) {
      const session = await launchSession(test.application, variant);
      expect(session.token).not.toBe('');
      expect(session.externalRoundId).not.toBe('');
      expect(gamesOf(variant, session.catalogue)).toHaveLength(variant.gameCount);

      const currency = variant.currencies[0] ?? 'EUR';
      const expected = deterministicWinFor(
        test.application,
        variant,
        session.externalRoundId,
        defaultStakeMinor(currency),
        currency,
      );
      const settlement = await settleSession(test.application, variant, session);
      expect(settlement.status).toBe(200);
      const settlementBody = await jsonOf(settlement);
      const payload = envelopePayloadOf(variant, settlementBody);
      expect(payload['winAmount']).toBe(expected.winAmount);
      expect(payload['isFinal']).toBe(true);

      const report = await reportOf(test.application, variant, session);
      expect(report.status).toBe(200);
      if (variant.reportFormat === 'csv') {
        expect(report.headers.get('content-type')).toContain('text/csv');
        const text = await report.text();
        expect(text.split('\n')[0]).toContain('external_round_id');
        expect(text).toContain(session.externalRoundId);
      } else {
        const reportBody = await jsonOf(report);
        const rows = envelopePayloadOf(variant, reportBody)['rows'];
        expect(Array.isArray(rows)).toBe(true);
        expect((rows as Record<string, unknown>[]).length).toBeGreaterThanOrEqual(1);
      }
      pullSessions.set(variant.id, session);
    }
    await test.application.flush();
    expect(receiver.packets).toHaveLength(0);
  });

  it('delivers bet and win callbacks only when the admin surface drives them', async () => {
    for (const variant of PROVIDER_VARIANTS) {
      const session = await launchSession(test.application, variant);
      expect((await driveSession(test.application, variant.id, session.token, 'bet')).status).toBe(
        200,
      );
      expect((await driveSession(test.application, variant.id, session.token, 'win')).status).toBe(
        200,
      );
      pushSessions.set(variant.id, session);
    }
    await test.application.flush();

    for (const variant of PROVIDER_VARIANTS) {
      const secret = providerSecretFor(test.config, variant);
      const packets = receiver.packets.filter((packet) => packet.provider === variant.id);
      expect(packets).toHaveLength(2);
      const [betPacket, winPacket] = packets;
      if (betPacket === undefined || winPacket === undefined) {
        continue;
      }
      const now = Date.now() / 1000;
      expect(verifyReferenceCallback(betPacket, secret, now)).toBe(true);
      expect(verifyReferenceCallback(winPacket, secret, now)).toBe(true);

      const betPayload = JSON.parse(betPacket.body) as Record<string, unknown>;
      const winPayload = JSON.parse(winPacket.body) as Record<string, unknown>;
      expect(LedgerV1BetArgsSchema.safeParse(betPayload).success).toBe(true);
      expect(LedgerV1WinArgsSchema.safeParse(winPayload).success).toBe(true);

      const session = pushSessions.get(variant.id);
      expect(session).toBeDefined();
      if (session === undefined) {
        continue;
      }
      expect(betPacket.headers['x-idempotency-key']).toBe(
        `${variant.id}:${session.externalRoundId}:bet`,
      );
      expect(winPacket.headers['x-idempotency-key']).toBe(
        `${variant.id}:${session.externalRoundId}:win`,
      );
    }
  });

  it('answers the play url with json for a live session', async () => {
    const session = pullSessions.get('studio-a');
    expect(session).toBeDefined();
    if (session === undefined) {
      return;
    }
    const play = await fetchApp(app(), 'GET', `/play?token=${session.token}`);
    expect(play.status).toBe(200);
    expect(play.headers.get('content-type')).toContain('application/json');
    const body = await jsonOf(play);
    expect(body['provider']).toBe('studio-a');
    expect(body['roundStatus']).toBe('closed');
  });
});

describe('discovery surface', () => {
  it('reports health, the ten protocol rows and an openapi document', async () => {
    const health = await jsonOf(await fetchApp(app(), 'GET', '/health'));
    expect(health['status']).toBe('ok');
    expect(health['providers']).toBe(10);

    const protocol = await jsonOf(await fetchApp(app(), 'GET', '/protocol'));
    const providers = protocol['providers'] as Record<string, unknown>[];
    expect(providers).toHaveLength(10);
    expect(new Set(providers.map((entry) => entry['signatureScheme'])).size).toBe(10);
    expect(new Set(providers.map((entry) => entry['id'])).size).toBe(10);

    const openapi = await jsonOf(await fetchApp(app(), 'GET', '/openapi.json'));
    expect(openapi['openapi']).toBe('3.0.3');
    const paths = openapi['paths'] as Record<string, unknown>;
    for (const variant of PROVIDER_VARIANTS) {
      expect(paths[variant.paths.catalogue]).toBeDefined();
      expect(paths[variant.paths.launch]).toBeDefined();
      expect(paths[variant.paths.end]).toBeDefined();
      expect(paths[variant.paths.report]).toBeDefined();
    }
    expect(paths['/play']).toBeDefined();
    expect(paths['/health']).toBeDefined();
    expect(paths['/protocol']).toBeDefined();
    expect(paths['/admin/state']).toBeDefined();
  });
});

describe('admin surface', () => {
  it('refuses admin calls without the token and lists variants with it', async () => {
    expect((await fetchApp(app(), 'GET', '/admin/providers')).status).toBe(401);
    const providers = await jsonOf(
      await fetchApp(app(), 'GET', '/admin/providers', { headers: adminHeaders() }),
    );
    expect(providers['providers']).toHaveLength(10);
    const state = await jsonOf(
      await fetchApp(app(), 'GET', '/admin/state', { headers: adminHeaders() }),
    );
    expect(state['sessions']).toBeGreaterThanOrEqual(10);
    expect(state['rounds']).toBeGreaterThanOrEqual(10);
  });

  it('injects and clears a catalogue fault', async () => {
    const target = providerVariant('studio-c');
    const session = await launchSession(test.application, target);
    await setFaultsFor(test.application, 'studio-c', { failCatalogue: true });
    const failed = await fetchApp(
      app(),
      'GET',
      operatorRequestPath(target, target.paths.catalogue, session.query),
      { headers: session.headers },
    );
    expect(failed.status).toBe(503);
    await fetchApp(app(), 'DELETE', '/admin/providers/studio-c/faults', {
      headers: adminHeaders(),
    });
    const recovered = await fetchApp(
      app(),
      'GET',
      operatorRequestPath(target, target.paths.catalogue, session.query),
      { headers: session.headers },
    );
    expect(recovered.status).toBe(200);
  });
});
