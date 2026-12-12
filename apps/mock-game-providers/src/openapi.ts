import type { MockProvidersConfig } from './config.js';
import { PROVIDER_VARIANTS, rtpOf, type ProviderVariant } from './variants.js';

export const MOCK_VERSION = '0.0.1';

type JsonObject = Record<string, unknown>;

const pathParameters = (path: string): JsonObject[] => {
  const parameters: JsonObject[] = [];
  for (const match of path.matchAll(/:([A-Za-z0-9_]+)/g)) {
    const name = match[1];
    if (name === undefined) {
      continue;
    }
    parameters.push({ name, in: 'path', required: true, schema: { type: 'string' } });
  }
  return parameters;
};

const pageParameters = (variant: ProviderVariant): JsonObject[] => {
  switch (variant.pagination) {
    case 'limit-offset':
      return [
        { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 100 } },
        { name: 'offset', in: 'query', schema: { type: 'integer' } },
      ];
    case 'cursor':
      return [
        { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 100 } },
        { name: 'cursor', in: 'query', schema: { type: 'string' } },
      ];
    case 'page':
      return [
        { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
        { name: 'pageSize', in: 'query', schema: { type: 'integer', maximum: 100 } },
      ];
    case 'none':
      return [];
  }
};

const errorResponses = (): JsonObject => ({
  '401': { description: 'operator credential rejected' },
  '404': { description: 'provider scope mismatch' },
  '503': { description: 'fault injection active' },
});

const operatorOperation = (
  variant: ProviderVariant,
  summary: string,
  path: string,
  options: { readonly body?: JsonObject; readonly contentType?: string } = {},
): JsonObject => ({
  tags: ['operator'],
  summary,
  description: `Variant ${variant.id}; auth scheme ${variant.authScheme}; envelope ${variant.envelope}; signature scheme ${variant.signatureScheme}.`,
  operationId: `${variant.id}-${summary.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  parameters: [...pathParameters(path), ...pageParameters(variant)],
  ...(options.body === undefined
    ? {}
    : {
        requestBody: {
          required: true,
          content: {
            [options.contentType ?? 'application/json']: { schema: options.body },
          },
        },
      }),
  responses: {
    '200': {
      description: `response envelope ${variant.envelope}`,
      content:
        variant.reportFormat === 'csv'
          ? { 'text/csv': { schema: { type: 'string' } }, 'application/json': {} }
          : { 'application/json': {} },
    },
    ...errorResponses(),
  },
});
const launchBody = (): JsonObject => ({
  type: 'object',
  required: ['userId', 'currency'],
  properties: {
    userId: { type: 'string', format: 'uuid' },
    gameId: { type: 'string', format: 'uuid' },
    currency: { type: 'string', enum: ['EUR', 'USD', 'BTC', 'ETH'] },
    amount: { type: 'string', pattern: '^\\d+(\\.\\d+)?$' },
    externalRoundId: { type: 'string', maxLength: 100 },
    language: { type: 'string' },
  },
});

const settleBody = (): JsonObject => ({
  type: 'object',
  properties: {
    externalRoundId: { type: 'string', maxLength: 100 },
    amount: { type: 'string', pattern: '^\\d+(\\.\\d+)?$' },
    isFinal: { type: 'boolean', enum: [true] },
  },
});

const variantPaths = (variant: ProviderVariant): JsonObject => ({
  [variant.paths.catalogue]: {
    get: operatorOperation(variant, 'catalogue', variant.paths.catalogue),
  },
  [variant.paths.launch]: {
    post: operatorOperation(variant, 'launch', variant.paths.launch, { body: launchBody() }),
  },
  [variant.paths.end]: {
    post: operatorOperation(variant, 'settle', variant.paths.end, { body: settleBody() }),
  },
  [variant.paths.report]: {
    get: operatorOperation(variant, 'report', variant.paths.report),
  },
});

const adminPaths = (): JsonObject => ({
  '/admin/providers': {
    get: {
      tags: ['admin'],
      summary: 'variants and current faults',
      security: [{ adminToken: [] }],
      responses: {
        '200': { description: 'variant table' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/providers/{provider}/faults': {
    post: {
      tags: ['admin'],
      summary: 'merge fault flags for one variant',
      security: [{ adminToken: [] }],
      parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
      responses: {
        '200': { description: 'fault profile' },
        '401': { description: 'admin token rejected' },
      },
    },
    delete: {
      tags: ['admin'],
      summary: 'reset fault flags for one variant',
      security: [{ adminToken: [] }],
      parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
      responses: {
        '200': { description: 'fault profile' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/providers/{provider}/reset': {
    post: {
      tags: ['admin'],
      summary: 'reset fault flags for one variant',
      security: [{ adminToken: [] }],
      parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
      responses: {
        '200': { description: 'fault profile' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/faults/reset': {
    post: {
      tags: ['admin'],
      summary: 'reset faults for every variant',
      security: [{ adminToken: [] }],
      responses: {
        '200': { description: 'fault table' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/state': {
    get: {
      tags: ['admin'],
      summary: 'counters, sizes and pending deliveries',
      security: [{ adminToken: [] }],
      responses: {
        '200': { description: 'state summary' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/failures': {
    get: {
      tags: ['admin'],
      summary: 'failed and rejected callback deliveries',
      security: [{ adminToken: [] }],
      responses: {
        '200': { description: 'failure queue' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/callbacks': {
    get: {
      tags: ['admin'],
      summary: 'recent callback deliveries',
      security: [{ adminToken: [] }],
      responses: {
        '200': { description: 'delivery log' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/reset': {
    post: {
      tags: ['admin'],
      summary: 'clear sessions, rounds, callbacks and faults',
      security: [{ adminToken: [] }],
      responses: {
        '200': { description: 'reset acknowledged' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/providers/{provider}/sessions/{token}/bet': {
    post: {
      tags: ['admin'],
      summary: 'push a bet callback for a session',
      security: [{ adminToken: [] }],
      parameters: [
        { name: 'provider', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: 'round summary' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/providers/{provider}/sessions/{token}/win': {
    post: {
      tags: ['admin'],
      summary: 'push a win callback for a session',
      security: [{ adminToken: [] }],
      parameters: [
        { name: 'provider', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: 'round summary' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/providers/{provider}/sessions/{token}/rollback': {
    post: {
      tags: ['admin'],
      summary: 'push a reverse callback for a session',
      security: [{ adminToken: [] }],
      parameters: [
        { name: 'provider', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: 'round summary' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
  '/admin/providers/{provider}/sessions/{token}/close': {
    post: {
      tags: ['admin'],
      summary: 'close a round without a callback',
      security: [{ adminToken: [] }],
      parameters: [
        { name: 'provider', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: 'round summary' },
        '401': { description: 'admin token rejected' },
      },
    },
  },
});

const discoveryPaths = (): JsonObject => ({
  '/health': {
    get: {
      tags: ['discovery'],
      summary: 'liveness and counters',
      responses: { '200': { description: 'health summary' } },
    },
  },
  '/protocol': {
    get: {
      tags: ['discovery'],
      summary: 'the ten variant protocol table',
      responses: { '200': { description: 'provider protocol table' } },
    },
  },
  '/openapi.json': {
    get: {
      tags: ['discovery'],
      summary: 'this document',
      responses: { '200': { description: 'OpenAPI document' } },
    },
  },
  '/play': {
    get: {
      tags: ['operator'],
      summary: 'session view for the play URL',
      parameters: [{ name: 'token', in: 'query', required: true, schema: { type: 'string' } }],
      responses: {
        '200': { description: 'session view', content: { 'application/json': {} } },
        '404': { description: 'session unknown' },
        '410': { description: 'session expired' },
      },
    },
  },
});

export const buildOpenApiDocument = (config: MockProvidersConfig): JsonObject => {
  const paths: JsonObject = {
    ...discoveryPaths(),
    ...adminPaths(),
  };
  for (const variant of PROVIDER_VARIANTS) {
    Object.assign(paths, variantPaths(variant));
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'OpenORA mock game providers',
      version: MOCK_VERSION,
      description:
        'Development-only simulator of ten neutral vendor protocols for operator integration work.',
    },
    servers: [{ url: `http://${config.host}:${config.port}` }],
    tags: [
      { name: 'operator', description: 'vendor facing endpoints, one path set per variant' },
      { name: 'admin', description: 'fault injection, state and session driving' },
      { name: 'discovery', description: 'health, protocol table and this document' },
    ],
    components: {
      securitySchemes: {
        adminToken: { type: 'apiKey', in: 'header', name: 'x-admin-token' },
      },
    },
    paths,
    'x-variants': PROVIDER_VARIANTS.map((variant) => ({
      id: variant.id,
      rtp: rtpOf(variant),
      currencies: variant.currencies,
      languages: variant.languages,
      authScheme: variant.authScheme,
      signatureScheme: variant.signatureScheme,
      envelope: variant.envelope,
      pagination: variant.pagination,
      reportFormat: variant.reportFormat,
    })),
  };
};
