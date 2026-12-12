import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const SIGNATURE_SCHEMES = [
  'hmac-sha256-timestamped',
  'hmac-sha256-base64',
  'hmac-sha256-request-line-query',
  'hmac-sha512',
  'jwt-hs256',
  'hmac-sha1-nonce',
  'hmac-sha256-canonical-json',
  'hmac-sha256-vendor-timestamp',
  'hmac-sha256-body-field',
  'hmac-sha256-aggregator',
] as const;
export type SignatureSchemeId = (typeof SIGNATURE_SCHEMES)[number];

export const SIGNATURE_WINDOW_SECONDS = 300;

export const SIGNATURE_PROBLEMS = [
  'missing_credential',
  'malformed',
  'timestamp_skew',
  'signature_mismatch',
  'replay',
] as const;
export type SignatureProblem = (typeof SIGNATURE_PROBLEMS)[number];

export type VerifyOutcome =
  | { readonly status: 'ok' }
  | { readonly status: 'invalid'; readonly problem: SignatureProblem };

type HmacAlgorithm = 'sha1' | 'sha256' | 'sha512';

const hmacHex = (algorithm: HmacAlgorithm, secret: string, data: string): string =>
  createHmac(algorithm, secret).update(data, 'utf8').digest('hex');

const hmacBase64 = (algorithm: HmacAlgorithm, secret: string, data: string): string =>
  createHmac(algorithm, secret).update(data, 'utf8').digest('base64');

export const sha256Hex = (data: string): string =>
  createHash('sha256').update(data, 'utf8').digest('hex');

const isRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === 'object' && input !== null && !Array.isArray(input);

const sortedEntries = (input: Record<string, unknown>): [string, unknown][] =>
  Object.entries(input).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

const sortValue = (input: unknown): unknown => {
  if (Array.isArray(input)) {
    return input.map((item) => sortValue(item));
  }
  if (isRecord(input)) {
    return Object.fromEntries(sortedEntries(input).map(([key, value]) => [key, sortValue(value)]));
  }
  return input;
};

export const stableStringify = (input: unknown): string => JSON.stringify(sortValue(input));

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const safeEqual = (left: string, right: string): boolean => {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
};

export const matchesSecret = (candidate: string | undefined, secret: string): boolean =>
  candidate !== undefined && safeEqual(candidate, secret);

export const JwtClaimsSchema = z.object({
  iss: z.string().min(1),
  sub: z.string().min(1),
  iat: z.number().int(),
  exp: z.number().int(),
  bodySha256: z.string().nullable(),
});
export type JwtClaims = z.infer<typeof JwtClaimsSchema>;

const encodeSegment = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

const decodeSegment = (segment: string): unknown =>
  parseJson(Buffer.from(segment, 'base64url').toString('utf8'));

export const signJwt = (secret: string, claims: JwtClaims): string => {
  const header = encodeSegment({ alg: 'HS256', typ: 'JWT' });
  const payload = encodeSegment(claims);
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${Buffer.from(createHmac('sha256', secret).update(signingInput, 'utf8').digest()).toString('base64url')}`;
};

export type JwtVerification =
  | { readonly status: 'ok'; readonly claims: JwtClaims }
  | { readonly status: 'invalid'; readonly problem: SignatureProblem };

export const verifyJwt = (token: string, secret: string, now: number): JwtVerification => {
  const segments = token.split('.');
  if (segments.length !== 3) {
    return { status: 'invalid', problem: 'malformed' };
  }
  const [header, payload, signature] = segments;
  if (header === undefined || payload === undefined || signature === undefined) {
    return { status: 'invalid', problem: 'malformed' };
  }
  const expected = Buffer.from(
    createHmac('sha256', secret).update(`${header}.${payload}`, 'utf8').digest(),
  ).toString('base64url');
  if (!safeEqual(expected, signature)) {
    return { status: 'invalid', problem: 'signature_mismatch' };
  }
  const decoded = JwtClaimsSchema.safeParse(decodeSegment(payload));
  if (!decoded.success) {
    return { status: 'invalid', problem: 'malformed' };
  }
  const claims = decoded.data;
  if (claims.exp < now - SIGNATURE_WINDOW_SECONDS || claims.iat > now + SIGNATURE_WINDOW_SECONDS) {
    return { status: 'invalid', problem: 'timestamp_skew' };
  }
  return { status: 'ok', claims };
};

export const signPayload = (secret: string, payload: Record<string, unknown>): string =>
  hmacHex('sha256', secret, JSON.stringify(payload));

export type DeliverySigningInput = {
  readonly scheme: SignatureSchemeId;
  readonly secret: string;
  readonly providerId: string;
  readonly method: string;
  readonly path: string;
  readonly timestamp: number;
  readonly nonce: string;
  readonly externalRoundId: string;
  readonly payload: Record<string, unknown>;
};

export type SignedDelivery = {
  readonly body: string;
  readonly headers: Record<string, string>;
  readonly query: Record<string, string>;
};

export const signDelivery = (input: DeliverySigningInput): SignedDelivery => {
  const body = JSON.stringify(input.payload);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-provider-id': input.providerId,
  };
  const timestamp = String(input.timestamp);

  switch (input.scheme) {
    case 'hmac-sha256-timestamped': {
      headers['x-ts'] = timestamp;
      headers['x-signature'] = hmacHex('sha256', input.secret, `${timestamp}.${body}`);
      return { body, headers, query: {} };
    }
    case 'hmac-sha256-base64': {
      headers['x-hub-signature-256'] = `sha256=${hmacBase64('sha256', input.secret, body)}`;
      return { body, headers, query: {} };
    }
    case 'hmac-sha256-request-line-query': {
      const signature = hmacHex(
        'sha256',
        input.secret,
        `${input.method}\n${input.path}\n${timestamp}\n${body}`,
      );
      return { body, headers, query: { ts: timestamp, sig: signature } };
    }
    case 'hmac-sha512': {
      headers['x-digest'] = hmacHex('sha512', input.secret, body);
      return { body, headers, query: {} };
    }
    case 'jwt-hs256': {
      headers['x-callback-token'] = signJwt(input.secret, {
        iss: input.providerId,
        sub: input.externalRoundId,
        iat: input.timestamp,
        exp: input.timestamp + SIGNATURE_WINDOW_SECONDS,
        bodySha256: sha256Hex(body),
      });
      return { body, headers, query: {} };
    }
    case 'hmac-sha1-nonce': {
      const signature = hmacBase64('sha1', input.secret, `${input.nonce}.${timestamp}.${body}`);
      headers['x-nonce'] = input.nonce;
      headers['x-ts'] = timestamp;
      headers['x-sig'] = signature;
      return { body, headers, query: {} };
    }
    case 'hmac-sha256-canonical-json': {
      headers['x-checksum'] = hmacHex('sha256', input.secret, stableStringify(input.payload));
      return { body, headers, query: {} };
    }
    case 'hmac-sha256-vendor-timestamp': {
      const signature = hmacHex('sha256', input.secret, `${input.providerId}.${timestamp}.${body}`);
      headers['x-ts'] = timestamp;
      headers['x-auth-signature'] = signature;
      return { body, headers, query: {} };
    }
    case 'hmac-sha256-body-field': {
      const signature = hmacHex('sha256', input.secret, body);
      return { body: JSON.stringify({ ...input.payload, signature }), headers, query: {} };
    }
    case 'hmac-sha256-aggregator': {
      const signature = hmacHex('sha256', input.secret, `${input.providerId}.${timestamp}.${body}`);
      headers['x-vendor'] = input.providerId;
      headers['x-ts'] = timestamp;
      headers['x-sig'] = signature;
      return { body, headers, query: {} };
    }
  }
};

export type ReplayCache = {
  readonly has: (key: string, now: number) => boolean;
  readonly remember: (key: string, now: number) => void;
};

export const createReplayCache = (windowSeconds: number): ReplayCache => {
  const seen = new Map<string, number>();
  return {
    has: (key, now) => {
      const recorded = seen.get(key);
      return recorded !== undefined && now - recorded <= windowSeconds;
    },
    remember: (key, now) => {
      for (const [storedKey, storedAt] of seen) {
        if (now - storedAt > windowSeconds) {
          seen.delete(storedKey);
        }
      }
      seen.set(key, now);
    },
  };
};

export type DeliveryVerificationInput = {
  readonly scheme: SignatureSchemeId;
  readonly secret: string;
  readonly providerId: string;
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly query: Readonly<Record<string, string | undefined>>;
  readonly now: number;
  readonly replay?: ReplayCache;
};

const headerOf = (
  headers: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined => headers[name.toLowerCase()];

const withinWindow = (timestamp: number, now: number): boolean =>
  Math.abs(now - timestamp) <= SIGNATURE_WINDOW_SECONDS;

export const verifyDelivery = (input: DeliveryVerificationInput): VerifyOutcome => {
  const headers = input.headers;
  const query = input.query;
  const timestampValue = headerOf(headers, 'x-ts') ?? query['ts'];
  const timestamp = timestampValue === undefined ? Number.NaN : Number(timestampValue);

  const result = ((): VerifyOutcome => {
    switch (input.scheme) {
      case 'hmac-sha256-timestamped': {
        const signature = headerOf(headers, 'x-signature');
        if (signature === undefined || Number.isNaN(timestamp)) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        if (!withinWindow(timestamp, input.now)) {
          return { status: 'invalid', problem: 'timestamp_skew' };
        }
        const expected = hmacHex('sha256', input.secret, `${timestampValue}.${input.body}`);
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha256-base64': {
        const header = headerOf(headers, 'x-hub-signature-256');
        if (header === undefined) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        const expected = `sha256=${hmacBase64('sha256', input.secret, input.body)}`;
        if (!safeEqual(expected, header)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha256-request-line-query': {
        const signature = query['sig'];
        if (signature === undefined || Number.isNaN(timestamp)) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        if (!withinWindow(timestamp, input.now)) {
          return { status: 'invalid', problem: 'timestamp_skew' };
        }
        const expected = hmacHex(
          'sha256',
          input.secret,
          `${input.method}\n${input.path}\n${timestampValue}\n${input.body}`,
        );
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha512': {
        const signature = headerOf(headers, 'x-digest');
        if (signature === undefined) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        const expected = hmacHex('sha512', input.secret, input.body);
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'jwt-hs256': {
        const token = headerOf(headers, 'x-callback-token');
        if (token === undefined) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        const verified = verifyJwt(token, input.secret, input.now);
        if (verified.status === 'invalid') {
          return verified;
        }
        if (verified.claims.bodySha256 !== sha256Hex(input.body)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha1-nonce': {
        const signature = headerOf(headers, 'x-sig');
        const nonce = headerOf(headers, 'x-nonce');
        if (signature === undefined || nonce === undefined || Number.isNaN(timestamp)) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        if (!withinWindow(timestamp, input.now)) {
          return { status: 'invalid', problem: 'timestamp_skew' };
        }
        const expected = hmacBase64(
          'sha1',
          input.secret,
          `${nonce}.${timestampValue}.${input.body}`,
        );
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha256-canonical-json': {
        const signature = headerOf(headers, 'x-checksum');
        if (signature === undefined) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        const parsed = parseJson(input.body);
        if (parsed === undefined) {
          return { status: 'invalid', problem: 'malformed' };
        }
        const expected = hmacHex('sha256', input.secret, stableStringify(parsed));
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha256-vendor-timestamp': {
        const signature = headerOf(headers, 'x-auth-signature');
        if (signature === undefined || Number.isNaN(timestamp)) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        if (!withinWindow(timestamp, input.now)) {
          return { status: 'invalid', problem: 'timestamp_skew' };
        }
        const expected = hmacHex(
          'sha256',
          input.secret,
          `${input.providerId}.${timestampValue}.${input.body}`,
        );
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha256-body-field': {
        const parsed = parseJson(input.body);
        if (!isRecord(parsed)) {
          return { status: 'invalid', problem: 'malformed' };
        }
        const signature = parsed['signature'];
        if (typeof signature !== 'string') {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        const payload = { ...parsed };
        delete payload['signature'];
        const expected = hmacHex('sha256', input.secret, JSON.stringify(payload));
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
      case 'hmac-sha256-aggregator': {
        const signature = headerOf(headers, 'x-sig');
        if (signature === undefined || Number.isNaN(timestamp)) {
          return { status: 'invalid', problem: 'missing_credential' };
        }
        if (!withinWindow(timestamp, input.now)) {
          return { status: 'invalid', problem: 'timestamp_skew' };
        }
        const vendor = headerOf(headers, 'x-vendor') ?? input.providerId;
        const expected = hmacHex(
          'sha256',
          input.secret,
          `${vendor}.${timestampValue}.${input.body}`,
        );
        if (!safeEqual(expected, signature)) {
          return { status: 'invalid', problem: 'signature_mismatch' };
        }
        return { status: 'ok' };
      }
    }
  })();

  if (result.status === 'invalid' || input.replay === undefined) {
    return result;
  }
  const replayKey = `${input.providerId}:${input.scheme}:${fingerprint(input)}`;
  if (input.replay.has(replayKey, input.now)) {
    return { status: 'invalid', problem: 'replay' };
  }
  input.replay.remember(replayKey, input.now);
  return result;
};

const fingerprint = (input: DeliveryVerificationInput): string => {
  const headerValue =
    headerOf(input.headers, 'x-signature') ??
    headerOf(input.headers, 'x-hub-signature-256') ??
    headerOf(input.headers, 'x-digest') ??
    headerOf(input.headers, 'x-callback-token') ??
    headerOf(input.headers, 'x-sig') ??
    headerOf(input.headers, 'x-checksum') ??
    headerOf(input.headers, 'x-auth-signature') ??
    input.query['sig'] ??
    `${input.body}`;
  return sha256Hex(`${headerValue}:${input.body}`);
};
