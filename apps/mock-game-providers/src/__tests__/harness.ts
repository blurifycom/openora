import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Hono } from 'hono';
import { createMockProvidersApp, type MockProvidersApplication } from '../app.js';
import { loadConfig, type MockProvidersConfig } from '../config.js';
import { silentLogger } from '../logger.js';
import { computeWinOutcome } from '../providers.js';
import { signJwt, SIGNATURE_WINDOW_SECONDS } from '../signatures.js';
import { providerVariant, type ProviderVariant } from '../variants.js';

const CALLBACK_TIMEOUT_MS = 500;
export const CALLBACK_MAX_ATTEMPTS = 3;

export type CallbackPacket = {
  readonly provider: string;
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
  readonly headers: Record<string, string>;
  readonly body: string;
};

export type CallbackReceiver = {
  readonly baseUrl: string;
  readonly packets: CallbackPacket[];
  readonly statuses: number[];
  close: () => Promise<void>;
};

export type ReceiverOptions = {
  readonly delayMs?: number;
};

export const startReceiver = async (options: ReceiverOptions = {}): Promise<CallbackReceiver> => {
  const packets: CallbackPacket[] = [];
  const statuses: number[] = [];
  const delayMs = options.delayMs ?? 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const segments = url.pathname.split('/').filter(Boolean);
      const provider = segments.at(-1) ?? '';
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') {
          headers[key] = value;
        }
      }
      const query: Record<string, string> = {};
      url.searchParams.forEach((value, key) => {
        query[key] = value;
      });
      packets.push({
        provider,
        method: request.method ?? 'POST',
        path: url.pathname,
        query,
        headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const respond = (): void => {
        if (response.destroyed) {
          return;
        }
        const status = statuses.shift() ?? 200;
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ status }));
      };
      if (delayMs > 0) {
        setTimeout(respond, delayMs);
        return;
      }
      respond();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/mock`,
    packets,
    statuses,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
};

export type TestApplication = {
  readonly config: MockProvidersConfig;
  readonly application: MockProvidersApplication;
};

export const createTestApp = (
  receiver: CallbackReceiver,
  overrides: Readonly<Record<string, string>> = {},
): TestApplication => {
  const config = loadConfig({
    MOCK_ADMIN_TOKEN: 'test-admin-token',
    MOCK_OPERATOR_CALLBACK_URL: receiver.baseUrl,
    MOCK_CALLBACK_TIMEOUT_MS: String(CALLBACK_TIMEOUT_MS),
    MOCK_CALLBACK_MAX_ATTEMPTS: String(CALLBACK_MAX_ATTEMPTS),
    MOCK_SEED: 'test-seed',
    ...overrides,
  });
  return {
    config,
    application: createMockProvidersApp(config, { logger: silentLogger }),
  };
};

export const fetchApp = async (
  app: Hono,
  method: string,
  path: string,
  options: { readonly headers?: Record<string, string>; readonly body?: unknown } = {},
): Promise<Response> => {
  const headers =
    options.body === undefined
      ? options.headers
      : { ...options.headers, 'content-type': 'application/json' };
  return app.fetch(
    new Request(`http://mock.local${path}`, {
      method,
      ...(headers === undefined ? {} : { headers }),
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
  );
};

export const jsonOf = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

export const adminHeaders = (): Record<string, string> => ({
  'x-admin-token': 'test-admin-token',
});

const fillPath = (template: string, params: Readonly<Record<string, string>>): string =>
  template.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => params[name] ?? '');

const pathParamsOf = (
  variant: ProviderVariant,
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> => ({
  lang: variant.languages[0] ?? 'en',
  vendor: variant.id,
  vendorId: variant.id,
  gameId: '00000000-0000-4000-8000-000000000000',
  ...overrides,
});

export const operatorRequestPath = (
  variant: ProviderVariant,
  template: string,
  query: Readonly<Record<string, string>>,
  params: Readonly<Record<string, string>> = {},
): string => {
  const filled = fillPath(template, pathParamsOf(variant, params));
  const url = new URL(`http://mock.local${filled}`);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return `${url.pathname}${url.search}`;
};

export const operatorHeaders = (
  variant: ProviderVariant,
  secret: string,
  now: number,
): Record<string, string> => {
  switch (variant.authScheme) {
    case 'api-key-header':
      return { 'x-api-key': secret };
    case 'query-key':
      return {};
    case 'bearer':
      return { authorization: `Bearer ${secret}` };
    case 'api-key-and-operator':
      return { 'x-operator-id': 'operator-1', 'x-api-key': secret };
    case 'signed-jwt':
      return {
        authorization: `Bearer ${signJwt(secret, {
          iss: 'operator',
          sub: 'operator-1',
          iat: now,
          exp: now + SIGNATURE_WINDOW_SECONDS,
          bodySha256: null,
        })}`,
      };
    case 'api-key-and-nonce':
      return { 'x-api-key': secret, 'x-nonce': 'nonce-1' };
    case 'partner-key':
      return { 'x-partner-key': secret };
    case 'query-api-key':
      return {};
    case 'tenant-and-key':
      return { 'x-tenant': 'tenant-1', 'x-key': secret };
    case 'aggregator-key':
      return { 'x-aggregator-key': secret };
  }
};

export const operatorQuery = (
  variant: ProviderVariant,
  secret: string,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> => {
  const query: Record<string, string> = { ...extra };
  if (variant.authScheme === 'query-key') {
    query['key'] = secret;
  }
  if (variant.authScheme === 'query-api-key') {
    query['apiKey'] = secret;
  }
  if (variant.requiresProviderQuery) {
    query['provider'] = variant.id;
  }
  return query;
};

const envelopePayload = (
  variant: ProviderVariant,
  body: Record<string, unknown>,
): Record<string, unknown> => {
  switch (variant.envelope) {
    case 'data-meta':
    case 'data-signature': {
      const data = body['data'];
      return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    }
    case 'payload-token': {
      const payload = body['payload'];
      return typeof payload === 'object' && payload !== null
        ? (payload as Record<string, unknown>)
        : {};
    }
    case 'flat':
    case 'flat-vendor':
      return body;
  }
};

export const gamesOf = (
  variant: ProviderVariant,
  body: Record<string, unknown>,
): Record<string, unknown>[] => {
  const games = envelopePayload(variant, body)['games'];
  return Array.isArray(games) ? (games as Record<string, unknown>[]) : [];
};

export const sessionTokenOf = (variant: ProviderVariant, body: Record<string, unknown>): string => {
  const payload = envelopePayload(variant, body);
  if (variant.envelope === 'payload-token') {
    const token = body['token'];
    return typeof token === 'string' ? token : '';
  }
  const token = payload['sessionToken'];
  return typeof token === 'string' ? token : '';
};

export const stringOf = (body: Record<string, unknown>, key: string): string =>
  typeof body[key] === 'string' ? body[key] : '';

export const providerSecretFor = (config: MockProvidersConfig, variant: ProviderVariant): string =>
  config.providerSecrets[variant.id];

const hmacDigest = (
  algorithm: 'sha1' | 'sha256' | 'sha512',
  secret: string,
  data: string,
  encoding: 'hex' | 'base64',
): string => createHmac(algorithm, secret).update(data, 'utf8').digest(encoding);

const sha256Of = (data: string): string => createHash('sha256').update(data, 'utf8').digest('hex');

export const stableJson = (value: unknown): string => {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) {
      return input.map((item) => normalize(item));
    }
    if (typeof input === 'object' && input !== null) {
      const record = input as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, normalize(record[key])]),
      );
    }
    return input;
  };
  return JSON.stringify(normalize(value));
};

export const verifyReferenceCallback = (
  packet: CallbackPacket,
  secret: string,
  now: number,
): boolean => {
  const variant = providerVariant(packet.provider as ProviderVariant['id']);
  const timestamp = Number(packet.headers['x-ts'] ?? packet.query['ts']);
  const withinWindow =
    !Number.isNaN(timestamp) && Math.abs(now - timestamp) <= SIGNATURE_WINDOW_SECONDS;
  switch (variant.signatureScheme) {
    case 'hmac-sha256-timestamped':
      return (
        withinWindow &&
        packet.headers['x-signature'] ===
          hmacDigest('sha256', secret, `${packet.headers['x-ts']}.${packet.body}`, 'hex')
      );
    case 'hmac-sha256-base64':
      return (
        packet.headers['x-hub-signature-256'] ===
        `sha256=${hmacDigest('sha256', secret, packet.body, 'base64')}`
      );
    case 'hmac-sha256-request-line-query':
      return (
        withinWindow &&
        packet.query['sig'] ===
          hmacDigest(
            'sha256',
            secret,
            `${packet.method}\n${packet.path}\n${packet.query['ts']}\n${packet.body}`,
            'hex',
          )
      );
    case 'hmac-sha512':
      return packet.headers['x-digest'] === hmacDigest('sha512', secret, packet.body, 'hex');
    case 'jwt-hs256': {
      const token = packet.headers['x-callback-token'];
      if (token === undefined) {
        return false;
      }
      const segments = token.split('.');
      const [header, payload, signature] = segments;
      if (header === undefined || payload === undefined || signature === undefined) {
        return false;
      }
      const expected = createHmac('sha256', secret)
        .update(`${header}.${payload}`, 'utf8')
        .digest('base64url');
      if (expected !== signature) {
        return false;
      }
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        exp: number;
        bodySha256: string;
      };
      return claims.exp >= now && claims.bodySha256 === sha256Of(packet.body);
    }
    case 'hmac-sha1-nonce':
      return (
        withinWindow &&
        packet.headers['x-sig'] ===
          hmacDigest(
            'sha1',
            secret,
            `${packet.headers['x-nonce']}.${packet.headers['x-ts']}.${packet.body}`,
            'base64',
          )
      );
    case 'hmac-sha256-canonical-json':
      return (
        packet.headers['x-checksum'] ===
        hmacDigest('sha256', secret, stableJson(JSON.parse(packet.body)), 'hex')
      );
    case 'hmac-sha256-vendor-timestamp':
      return (
        withinWindow &&
        packet.headers['x-auth-signature'] ===
          hmacDigest(
            'sha256',
            secret,
            `${packet.provider}.${packet.headers['x-ts']}.${packet.body}`,
            'hex',
          )
      );
    case 'hmac-sha256-body-field': {
      const parsed = JSON.parse(packet.body) as Record<string, unknown>;
      const signature = parsed['signature'];
      if (typeof signature !== 'string') {
        return false;
      }
      const payload = { ...parsed };
      delete payload['signature'];
      return signature === hmacDigest('sha256', secret, JSON.stringify(payload), 'hex');
    }
    case 'hmac-sha256-aggregator':
      return (
        withinWindow &&
        packet.headers['x-sig'] ===
          hmacDigest(
            'sha256',
            secret,
            `${packet.headers['x-vendor']}.${packet.headers['x-ts']}.${packet.body}`,
            'hex',
          )
      );
  }
};

export const USER_ID = '11111111-1111-4111-8111-111111111111';

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export type LaunchedSession = {
  readonly token: string;
  readonly gameId: string;
  readonly externalRoundId: string;
  readonly headers: Record<string, string>;
  readonly query: Record<string, string>;
  readonly catalogue: Record<string, unknown>;
  readonly body: Record<string, unknown>;
};

export const launchSession = async (
  application: MockProvidersApplication,
  variant: ProviderVariant,
  overrides: {
    readonly currency?: string;
    readonly amount?: string;
    readonly externalRoundId?: string;
    readonly userId?: string;
  } = {},
): Promise<LaunchedSession> => {
  const secret = providerSecretFor(application.config, variant);
  const headers = operatorHeaders(variant, secret, nowSeconds());
  const query = operatorQuery(variant, secret);
  const pageQuery =
    variant.pagination === 'limit-offset' || variant.pagination === 'cursor'
      ? { limit: '100' }
      : variant.pagination === 'page'
        ? { pageSize: '100' }
        : {};
  const catalogueResponse = await fetchApp(
    application.app,
    'GET',
    operatorRequestPath(variant, variant.paths.catalogue, { ...query, ...pageQuery }),
    { headers },
  );
  const catalogue = await jsonOf(catalogueResponse);
  const gameId = stringOf(gamesOf(variant, catalogue)[0] ?? {}, 'gameId');
  const currency = overrides.currency ?? variant.currencies[0] ?? 'EUR';
  const launchResponse = await fetchApp(
    application.app,
    'POST',
    operatorRequestPath(variant, variant.paths.launch, query, { gameId }),
    {
      headers,
      body: {
        userId: overrides.userId ?? USER_ID,
        gameId,
        currency,
        ...(overrides.amount === undefined ? {} : { amount: overrides.amount }),
        ...(overrides.externalRoundId === undefined
          ? {}
          : { externalRoundId: overrides.externalRoundId }),
      },
    },
  );
  const body = await jsonOf(launchResponse);
  return {
    token: sessionTokenOf(variant, body),
    gameId,
    externalRoundId: stringOf(envelopePayload(variant, body), 'externalRoundId'),
    headers,
    query,
    catalogue,
    body,
  };
};

export const settleSession = async (
  application: MockProvidersApplication,
  variant: ProviderVariant,
  session: Pick<LaunchedSession, 'headers' | 'query' | 'externalRoundId'>,
  amount?: string,
  isFinal?: boolean,
): Promise<Response> =>
  fetchApp(
    application.app,
    'POST',
    operatorRequestPath(variant, variant.paths.end, session.query, {
      externalRoundId: session.externalRoundId,
    }),
    {
      headers: session.headers,
      body: {
        ...(amount === undefined ? {} : { amount }),
        ...(isFinal === undefined ? {} : { isFinal }),
        externalRoundId: session.externalRoundId,
      },
    },
  );

export const reportOf = async (
  application: MockProvidersApplication,
  variant: ProviderVariant,
  session: Pick<LaunchedSession, 'headers' | 'query'>,
): Promise<Response> =>
  fetchApp(
    application.app,
    'GET',
    operatorRequestPath(variant, variant.paths.report, session.query),
    { headers: session.headers },
  );

export const driveSession = async (
  application: MockProvidersApplication,
  providerId: string,
  token: string,
  action: 'bet' | 'win' | 'rollback' | 'close',
  body: Record<string, unknown> = {},
): Promise<Response> =>
  fetchApp(application.app, 'POST', `/admin/providers/${providerId}/sessions/${token}/${action}`, {
    headers: adminHeaders(),
    body,
  });

export const setFaultsFor = async (
  application: MockProvidersApplication,
  providerId: string,
  faults: Record<string, unknown>,
): Promise<Response> =>
  fetchApp(application.app, 'POST', `/admin/providers/${providerId}/faults`, {
    headers: adminHeaders(),
    body: faults,
  });

export const envelopePayloadOf = envelopePayload;

export type WinExpectation = {
  readonly winMinor: bigint;
  readonly winAmount: string;
  readonly multiplier: string;
};

export const deterministicWinFor = (
  application: MockProvidersApplication,
  variant: ProviderVariant,
  externalRoundId: string,
  betMinor: bigint,
  currency: ProviderVariant['currencies'][number],
): WinExpectation =>
  computeWinOutcome({
    seed: application.config.seed,
    providerId: variant.id,
    externalRoundId,
    currency,
    betMinor,
    rtpScaled: variant.rtpScaled,
  });
