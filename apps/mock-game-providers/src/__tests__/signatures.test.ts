import { describe, expect, it } from 'vitest';
import {
  createReplayCache,
  matchesSecret,
  signDelivery,
  verifyDelivery,
  SIGNATURE_WINDOW_SECONDS,
  type SignedDelivery,
} from '../signatures.js';
import { PROVIDER_VARIANTS, providerVariant, type ProviderVariant } from '../variants.js';
import { verifyReferenceCallback, type CallbackPacket } from './harness.js';

const SECRET = 'unit-secret';
const NOW = 1_800_000_000;
const TIMESTAMPED_SCHEMES = new Set([
  'hmac-sha256-timestamped',
  'hmac-sha256-request-line-query',
  'jwt-hs256',
  'hmac-sha1-nonce',
  'hmac-sha256-vendor-timestamp',
  'hmac-sha256-aggregator',
]);
const PAYLOAD = {
  providerName: 'studio-a',
  providerRefId: 'round-1:bet',
  amount: '1.00',
  externalRoundId: 'round-1',
};

const pathOf = (variant: ProviderVariant): string => `/mock/${variant.id}`;

const signFor = (variant: ProviderVariant): SignedDelivery =>
  signDelivery({
    scheme: variant.signatureScheme,
    secret: SECRET,
    providerId: variant.id,
    method: 'POST',
    path: pathOf(variant),
    timestamp: NOW,
    nonce: 'nonce-1',
    externalRoundId: 'round-1',
    payload: PAYLOAD,
  });

const packetOf = (variant: ProviderVariant, signed: SignedDelivery): CallbackPacket => ({
  provider: variant.id,
  method: 'POST',
  path: pathOf(variant),
  query: signed.query,
  headers: signed.headers,
  body: signed.body,
});

const verifyFor = (
  variant: ProviderVariant,
  signed: SignedDelivery,
  options: {
    readonly now?: number;
    readonly secret?: string;
    readonly body?: string;
    readonly replay?: ReturnType<typeof createReplayCache>;
  } = {},
) =>
  verifyDelivery({
    scheme: variant.signatureScheme,
    secret: options.secret ?? SECRET,
    providerId: variant.id,
    method: 'POST',
    path: pathOf(variant),
    body: options.body ?? signed.body,
    headers: signed.headers,
    query: signed.query,
    now: options.now ?? NOW,
    ...(options.replay === undefined ? {} : { replay: options.replay }),
  });

describe('callback signature schemes', () => {
  it('binds ten distinct schemes to ten variants', () => {
    expect(new Set(PROVIDER_VARIANTS.map((variant) => variant.signatureScheme)).size).toBe(10);
    expect(PROVIDER_VARIANTS).toHaveLength(10);
  });

  for (const variant of PROVIDER_VARIANTS) {
    describe(variant.id, () => {
      const signed = signFor(variant);

      it('accepts a correctly signed delivery', () => {
        expect(verifyFor(variant, signed)).toEqual({ status: 'ok' });
      });

      it('is accepted by the reference verifier', () => {
        expect(verifyReferenceCallback(packetOf(variant, signed), SECRET, NOW)).toBe(true);
      });

      it('signs the same input deterministically', () => {
        const repeated = signFor(variant);
        expect(repeated.body).toBe(signed.body);
        expect(repeated.query).toEqual(signed.query);
      });

      it('rejects a tampered body', () => {
        const tampered = signed.body.replace('1.00', '9.99');
        expect(tampered).not.toBe(signed.body);
        expect(verifyFor(variant, signed, { body: tampered })).toEqual({
          status: 'invalid',
          problem: 'signature_mismatch',
        });
        expect(
          verifyReferenceCallback({ ...packetOf(variant, signed), body: tampered }, SECRET, NOW),
        ).toBe(false);
      });

      it('rejects a wrong secret', () => {
        expect(verifyFor(variant, signed, { secret: 'another-secret' })).toEqual({
          status: 'invalid',
          problem: 'signature_mismatch',
        });
      });

      it('rejects a replayed delivery', () => {
        const replay = createReplayCache(SIGNATURE_WINDOW_SECONDS);
        expect(verifyFor(variant, signed, { replay })).toEqual({ status: 'ok' });
        expect(verifyFor(variant, signed, { replay })).toEqual({
          status: 'invalid',
          problem: 'replay',
        });
      });

      if (TIMESTAMPED_SCHEMES.has(variant.signatureScheme)) {
        it('rejects a stale timestamp', () => {
          expect(
            verifyFor(variant, signed, { now: NOW + SIGNATURE_WINDOW_SECONDS * 2 + 30 }),
          ).toEqual({
            status: 'invalid',
            problem: 'timestamp_skew',
          });
        });
      }
    });
  }

  it('expires a replay entry after the window measured in seconds', () => {
    const replay = createReplayCache(SIGNATURE_WINDOW_SECONDS);
    const untimed = providerVariant('studio-b');
    const signed = signFor(untimed);
    expect(verifyFor(untimed, signed, { replay })).toEqual({ status: 'ok' });
    expect(verifyFor(untimed, signed, { replay })).toEqual({
      status: 'invalid',
      problem: 'replay',
    });
    expect(verifyFor(untimed, signed, { replay, now: NOW + SIGNATURE_WINDOW_SECONDS + 1 })).toEqual(
      { status: 'ok' },
    );
  });

  it('never matches a secret by prefix or absence', () => {
    expect(matchesSecret(SECRET, SECRET)).toBe(true);
    expect(matchesSecret(`${SECRET}-extra`, SECRET)).toBe(false);
    expect(matchesSecret(SECRET.slice(0, -1), SECRET)).toBe(false);
    expect(matchesSecret(undefined, SECRET)).toBe(false);
  });

  it('uses the documented variant to secret to scheme table', () => {
    expect(providerVariant('studio-a').signatureScheme).toBe('hmac-sha256-timestamped');
    expect(providerVariant('studio-j').signatureScheme).toBe('hmac-sha256-aggregator');
  });
});
