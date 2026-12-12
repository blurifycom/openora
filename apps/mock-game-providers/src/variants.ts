import { z } from 'zod';
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from './money.js';
import { matchesSecret, signPayload, verifyJwt, type SignatureSchemeId } from './signatures.js';

export const PROVIDER_IDS = [
  'studio-a',
  'studio-b',
  'studio-c',
  'studio-d',
  'studio-e',
  'studio-f',
  'studio-g',
  'studio-h',
  'studio-i',
  'studio-j',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const AUTH_SCHEMES = [
  'api-key-header',
  'query-key',
  'bearer',
  'api-key-and-operator',
  'signed-jwt',
  'api-key-and-nonce',
  'partner-key',
  'query-api-key',
  'tenant-and-key',
  'aggregator-key',
] as const;
export type AuthScheme = (typeof AUTH_SCHEMES)[number];

export const ENVELOPE_STYLES = [
  'flat',
  'data-meta',
  'payload-token',
  'data-signature',
  'flat-vendor',
] as const;
export type EnvelopeStyle = (typeof ENVELOPE_STYLES)[number];

export const PAGINATION_STYLES = ['limit-offset', 'cursor', 'page', 'none'] as const;
export type PaginationStyle = (typeof PAGINATION_STYLES)[number];

export const REPORT_FORMATS = ['json', 'csv'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const ROUND_ID_SOURCES = ['path', 'body'] as const;
export type RoundIdSource = (typeof ROUND_ID_SOURCES)[number];

export const FAULT_FLAG_NAMES = [
  'failCatalogue',
  'failLaunch',
  'failEnd',
  'failReport',
  'badSignature',
  'duplicateCallback',
  'callbackTimeout',
  'outOfOrder',
  'staleToken',
  'rejectCurrency',
  'badAmountPrecision',
] as const;
export type FaultFlagName = (typeof FAULT_FLAG_NAMES)[number];

export type FaultProfile = {
  readonly latencyMs: number;
} & Readonly<Record<FaultFlagName, boolean>>;

export const FaultProfileSchema = z.object({
  latencyMs: z.number().int().min(0).max(30_000).default(0),
  failCatalogue: z.boolean().default(false),
  failLaunch: z.boolean().default(false),
  failEnd: z.boolean().default(false),
  failReport: z.boolean().default(false),
  badSignature: z.boolean().default(false),
  duplicateCallback: z.boolean().default(false),
  callbackTimeout: z.boolean().default(false),
  outOfOrder: z.boolean().default(false),
  staleToken: z.boolean().default(false),
  rejectCurrency: z.boolean().default(false),
  badAmountPrecision: z.boolean().default(false),
});

export const FaultPatchSchema = FaultProfileSchema.partial();
export type FaultPatch = z.infer<typeof FaultPatchSchema>;

export const DEFAULT_FAULTS: FaultProfile = {
  latencyMs: 0,
  failCatalogue: false,
  failLaunch: false,
  failEnd: false,
  failReport: false,
  badSignature: false,
  duplicateCallback: false,
  callbackTimeout: false,
  outOfOrder: false,
  staleToken: false,
  rejectCurrency: false,
  badAmountPrecision: false,
};

export const applyFaultPatch = (current: FaultProfile, patch: FaultPatch): FaultProfile => ({
  latencyMs: patch.latencyMs ?? current.latencyMs,
  failCatalogue: patch.failCatalogue ?? current.failCatalogue,
  failLaunch: patch.failLaunch ?? current.failLaunch,
  failEnd: patch.failEnd ?? current.failEnd,
  failReport: patch.failReport ?? current.failReport,
  badSignature: patch.badSignature ?? current.badSignature,
  duplicateCallback: patch.duplicateCallback ?? current.duplicateCallback,
  callbackTimeout: patch.callbackTimeout ?? current.callbackTimeout,
  outOfOrder: patch.outOfOrder ?? current.outOfOrder,
  staleToken: patch.staleToken ?? current.staleToken,
  rejectCurrency: patch.rejectCurrency ?? current.rejectCurrency,
  badAmountPrecision: patch.badAmountPrecision ?? current.badAmountPrecision,
});

export type VariantPaths = {
  readonly catalogue: string;
  readonly launch: string;
  readonly end: string;
  readonly report: string;
};

export type ProviderVariant = {
  readonly id: ProviderId;
  readonly ledgerProviderName: ProviderId;
  readonly signatureScheme: SignatureSchemeId;
  readonly authScheme: AuthScheme;
  readonly envelope: EnvelopeStyle;
  readonly pagination: PaginationStyle;
  readonly reportFormat: ReportFormat;
  readonly roundIdSource: RoundIdSource;
  readonly requiresProviderQuery: boolean;
  readonly paths: VariantPaths;
  readonly languages: readonly string[];
  readonly currencies: readonly SupportedCurrency[];
  readonly rtpScaled: number;
  readonly gameCount: number;
  readonly baseLatencyMs: number;
  readonly secretEnvVar: string;
};

export const PROVIDER_VARIANTS: readonly ProviderVariant[] = [
  {
    id: 'studio-a',
    ledgerProviderName: 'studio-a',
    signatureScheme: 'hmac-sha256-timestamped',
    authScheme: 'api-key-header',
    envelope: 'flat',
    pagination: 'limit-offset',
    reportFormat: 'json',
    roundIdSource: 'path',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/v1/studio-a/games',
      launch: '/v1/studio-a/launch',
      end: '/v1/studio-a/rounds/:externalRoundId/end',
      report: '/v1/studio-a/report',
    },
    languages: ['en', 'de'],
    currencies: ['EUR', 'USD'],
    rtpScaled: 9500,
    gameCount: 24,
    baseLatencyMs: 0,
    secretEnvVar: 'MOCK_STUDIO_A_SECRET',
  },
  {
    id: 'studio-b',
    ledgerProviderName: 'studio-b',
    signatureScheme: 'hmac-sha256-base64',
    authScheme: 'query-key',
    envelope: 'flat',
    pagination: 'cursor',
    reportFormat: 'csv',
    roundIdSource: 'body',
    requiresProviderQuery: true,
    paths: {
      catalogue: '/api/v2/catalogue',
      launch: '/api/v2/start',
      end: '/api/v2/settle',
      report: '/api/v2/report',
    },
    languages: ['en'],
    currencies: ['EUR', 'USD', 'BTC'],
    rtpScaled: 9600,
    gameCount: 36,
    baseLatencyMs: 5,
    secretEnvVar: 'MOCK_STUDIO_B_SECRET',
  },
  {
    id: 'studio-c',
    ledgerProviderName: 'studio-c',
    signatureScheme: 'hmac-sha256-request-line-query',
    authScheme: 'bearer',
    envelope: 'data-meta',
    pagination: 'page',
    reportFormat: 'json',
    roundIdSource: 'path',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/:lang/casino/:vendor/games',
      launch: '/:lang/casino/:vendor/sessions',
      end: '/:lang/casino/:vendor/rounds/:externalRoundId/end',
      report: '/:lang/casino/:vendor/reports',
    },
    languages: ['en', 'de', 'fr'],
    currencies: ['EUR'],
    rtpScaled: 9240,
    gameCount: 12,
    baseLatencyMs: 2,
    secretEnvVar: 'MOCK_STUDIO_C_SECRET',
  },
  {
    id: 'studio-d',
    ledgerProviderName: 'studio-d',
    signatureScheme: 'hmac-sha512',
    authScheme: 'api-key-and-operator',
    envelope: 'flat',
    pagination: 'limit-offset',
    reportFormat: 'csv',
    roundIdSource: 'body',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/wallet/v3/catalog',
      launch: '/wallet/v3/open',
      end: '/wallet/v3/finish',
      report: '/wallet/v3/report',
    },
    languages: ['en', 'es'],
    currencies: ['EUR', 'USD', 'BTC', 'ETH'],
    rtpScaled: 9700,
    gameCount: 60,
    baseLatencyMs: 8,
    secretEnvVar: 'MOCK_STUDIO_D_SECRET',
  },
  {
    id: 'studio-e',
    ledgerProviderName: 'studio-e',
    signatureScheme: 'jwt-hs256',
    authScheme: 'signed-jwt',
    envelope: 'payload-token',
    pagination: 'none',
    reportFormat: 'json',
    roundIdSource: 'body',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/games/:vendor/:gameId/list',
      launch: '/games/:vendor/:gameId/open',
      end: '/games/:vendor/:gameId/settle',
      report: '/games/:vendor/:gameId/report',
    },
    languages: ['en'],
    currencies: ['USD'],
    rtpScaled: 9400,
    gameCount: 18,
    baseLatencyMs: 0,
    secretEnvVar: 'MOCK_STUDIO_E_SECRET',
  },
  {
    id: 'studio-f',
    ledgerProviderName: 'studio-f',
    signatureScheme: 'hmac-sha1-nonce',
    authScheme: 'api-key-and-nonce',
    envelope: 'flat',
    pagination: 'cursor',
    reportFormat: 'json',
    roundIdSource: 'body',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/seamless/list',
      launch: '/seamless/play',
      end: '/seamless/finish',
      report: '/seamless/report',
    },
    languages: ['en', 'pt'],
    currencies: ['BTC', 'ETH'],
    rtpScaled: 9310,
    gameCount: 20,
    baseLatencyMs: 3,
    secretEnvVar: 'MOCK_STUDIO_F_SECRET',
  },
  {
    id: 'studio-g',
    ledgerProviderName: 'studio-g',
    signatureScheme: 'hmac-sha256-canonical-json',
    authScheme: 'partner-key',
    envelope: 'flat',
    pagination: 'limit-offset',
    reportFormat: 'csv',
    roundIdSource: 'body',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/casino/v1/games',
      launch: '/casino/v1/sessions',
      end: '/casino/v1/close',
      report: '/casino/v1/report',
    },
    languages: ['en', 'de'],
    currencies: ['EUR', 'USD'],
    rtpScaled: 9550,
    gameCount: 30,
    baseLatencyMs: 6,
    secretEnvVar: 'MOCK_STUDIO_G_SECRET',
  },
  {
    id: 'studio-h',
    ledgerProviderName: 'studio-h',
    signatureScheme: 'hmac-sha256-vendor-timestamp',
    authScheme: 'query-api-key',
    envelope: 'flat',
    pagination: 'page',
    reportFormat: 'json',
    roundIdSource: 'body',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/integration/pay/catalogue',
      launch: '/integration/pay/launch',
      end: '/integration/pay/settle',
      report: '/integration/pay/report',
    },
    languages: ['en', 'it'],
    currencies: ['EUR', 'ETH'],
    rtpScaled: 9650,
    gameCount: 16,
    baseLatencyMs: 0,
    secretEnvVar: 'MOCK_STUDIO_H_SECRET',
  },
  {
    id: 'studio-i',
    ledgerProviderName: 'studio-i',
    signatureScheme: 'hmac-sha256-body-field',
    authScheme: 'tenant-and-key',
    envelope: 'data-signature',
    pagination: 'cursor',
    reportFormat: 'json',
    roundIdSource: 'body',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/api/games/list',
      launch: '/api/games/open',
      end: '/api/games/close',
      report: '/api/games/report',
    },
    languages: ['en'],
    currencies: ['USD', 'BTC'],
    rtpScaled: 9350,
    gameCount: 48,
    baseLatencyMs: 4,
    secretEnvVar: 'MOCK_STUDIO_I_SECRET',
  },
  {
    id: 'studio-j',
    ledgerProviderName: 'studio-j',
    signatureScheme: 'hmac-sha256-aggregator',
    authScheme: 'aggregator-key',
    envelope: 'flat-vendor',
    pagination: 'cursor',
    reportFormat: 'json',
    roundIdSource: 'body',
    requiresProviderQuery: false,
    paths: {
      catalogue: '/aggregator/:vendorId/catalogue',
      launch: '/aggregator/:vendorId/launch',
      end: '/aggregator/:vendorId/settle',
      report: '/aggregator/:vendorId/report',
    },
    languages: ['en', 'de', 'es'],
    currencies: ['EUR', 'USD', 'BTC', 'ETH'],
    rtpScaled: 9200,
    gameCount: 42,
    baseLatencyMs: 10,
    secretEnvVar: 'MOCK_STUDIO_J_SECRET',
  },
];

export const providerVariant = (id: ProviderId): ProviderVariant => {
  const variant = PROVIDER_VARIANTS.find((candidate) => candidate.id === id);
  if (variant === undefined) {
    throw new Error(`unknown provider: ${id}`);
  }
  return variant;
};

export const isProviderId = (value: string): value is ProviderId =>
  PROVIDER_IDS.some((providerId) => providerId === value);

export const rtpOf = (variant: ProviderVariant): number => variant.rtpScaled / 10_000;

export type OperatorRequestView = {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly query: Readonly<Record<string, string | undefined>>;
};

export type OperatorAuthOutcome = 'ok' | 'denied';

const headerOf = (view: OperatorRequestView, name: string): string | undefined =>
  view.headers[name];

const queryOf = (view: OperatorRequestView, name: string): string | undefined => view.query[name];

const bearerToken = (view: OperatorRequestView): string | undefined => {
  const authorization = headerOf(view, 'authorization');
  if (authorization === undefined) {
    return undefined;
  }
  const match = /^Bearer (.+)$/.exec(authorization);
  return match?.[1];
};

export const authenticateOperator = (
  variant: ProviderVariant,
  view: OperatorRequestView,
  secret: string,
  now: number,
): OperatorAuthOutcome => {
  switch (variant.authScheme) {
    case 'api-key-header':
      return matchesSecret(headerOf(view, 'x-api-key'), secret) ? 'ok' : 'denied';
    case 'query-key':
      return matchesSecret(queryOf(view, 'key'), secret) ? 'ok' : 'denied';
    case 'bearer':
      return matchesSecret(bearerToken(view), secret) ? 'ok' : 'denied';
    case 'api-key-and-operator':
      return headerOf(view, 'x-operator-id') !== undefined &&
        matchesSecret(headerOf(view, 'x-api-key'), secret)
        ? 'ok'
        : 'denied';
    case 'signed-jwt': {
      const token = bearerToken(view);
      if (token === undefined) {
        return 'denied';
      }
      return verifyJwt(token, secret, now).status === 'ok' ? 'ok' : 'denied';
    }
    case 'api-key-and-nonce':
      return headerOf(view, 'x-nonce') !== undefined &&
        matchesSecret(headerOf(view, 'x-api-key'), secret)
        ? 'ok'
        : 'denied';
    case 'partner-key':
      return matchesSecret(headerOf(view, 'x-partner-key'), secret) ? 'ok' : 'denied';
    case 'query-api-key':
      return matchesSecret(queryOf(view, 'apiKey'), secret) ? 'ok' : 'denied';
    case 'tenant-and-key':
      return headerOf(view, 'x-tenant') !== undefined &&
        matchesSecret(headerOf(view, 'x-key'), secret)
        ? 'ok'
        : 'denied';
    case 'aggregator-key':
      return matchesSecret(headerOf(view, 'x-aggregator-key'), secret) ? 'ok' : 'denied';
  }
};

export type ProviderScope = {
  readonly params: Readonly<Record<string, string | undefined>>;
  readonly query: Readonly<Record<string, string | undefined>>;
};

export const matchesProviderScope = (variant: ProviderVariant, scope: ProviderScope): boolean => {
  if (variant.requiresProviderQuery && scope.query['provider'] !== variant.id) {
    return false;
  }
  const pathProvider = scope.params['vendor'] ?? scope.params['vendorId'];
  if (pathProvider !== undefined && pathProvider !== variant.id) {
    return false;
  }
  const language = scope.params['lang'];
  if (language !== undefined && !variant.languages.includes(language)) {
    return false;
  }
  return true;
};

export type ResponsePage = {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly cursor: string | null;
};

export type EnvelopeInput = {
  readonly payload: Record<string, unknown>;
  readonly secret: string;
  readonly token: string | null;
  readonly page: ResponsePage | null;
  readonly requestId: string;
};

export const wrapPayload = (
  variant: ProviderVariant,
  input: EnvelopeInput,
): Record<string, unknown> => {
  switch (variant.envelope) {
    case 'flat':
      return { ...input.payload };
    case 'data-meta':
      return {
        data: input.payload,
        meta: {
          provider: variant.id,
          requestId: input.requestId,
          ...(input.page === null
            ? {}
            : {
                page: input.page.page,
                pageSize: input.page.pageSize,
                total: input.page.total,
                cursor: input.page.cursor,
              }),
        },
      };
    case 'payload-token':
      return { payload: input.payload, token: input.token ?? input.requestId };
    case 'data-signature':
      return { data: input.payload, signature: signPayload(input.secret, input.payload) };
    case 'flat-vendor':
      return { ...input.payload, vendorId: variant.id };
  }
};

export type PageWindow = {
  readonly offset: number;
  readonly limit: number;
  readonly page: number;
  readonly pageSize: number;
};

const readNonNegativeInt = (value: string | undefined, fallback: number, max: number): number => {
  const parsed = value === undefined ? Number.NaN : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return fallback;
  }
  return Math.min(parsed, max);
};

const readPositiveInt = (value: string | undefined, fallback: number, max: number): number =>
  Math.max(1, readNonNegativeInt(value, fallback, max));

export const readPageWindow = (
  variant: ProviderVariant,
  query: Readonly<Record<string, string | undefined>>,
): PageWindow => {
  switch (variant.pagination) {
    case 'limit-offset': {
      const limit = readPositiveInt(query['limit'], 20, 100);
      const offset = readNonNegativeInt(query['offset'], 0, 1_000_000);
      return { offset, limit, page: Math.floor(offset / limit) + 1, pageSize: limit };
    }
    case 'cursor': {
      const limit = readPositiveInt(query['limit'], 20, 100);
      const offset = readNonNegativeInt(query['cursor'], 0, 1_000_000);
      return { offset, limit, page: Math.floor(offset / limit) + 1, pageSize: limit };
    }
    case 'page': {
      const page = readPositiveInt(query['page'], 1, 100_000);
      const pageSize = readPositiveInt(query['pageSize'], 20, 100);
      return { offset: (page - 1) * pageSize, limit: pageSize, page, pageSize };
    }
    case 'none':
      return { offset: 0, limit: 200, page: 1, pageSize: 200 };
  }
};

export const toResponsePage = (
  variant: ProviderVariant,
  window: PageWindow,
  total: number,
): ResponsePage => {
  const nextOffset = window.offset + window.limit;
  return {
    page: window.page,
    pageSize: window.pageSize,
    total,
    cursor: variant.pagination === 'cursor' && nextOffset < total ? String(nextOffset) : null,
  };
};

export const isSupportedCurrency = (value: string): value is SupportedCurrency =>
  SUPPORTED_CURRENCIES.some((currency) => currency === value);
