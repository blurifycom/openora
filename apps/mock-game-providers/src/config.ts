import { z } from 'zod';
import { providerVariant, type ProviderId } from './variants.js';

const envFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const EnvSchema = z.object({
  NODE_ENV: z.string().optional(),
  MOCK_PROVIDERS_PORT: z.coerce.number().int().min(1).max(65_535).default(4310),
  MOCK_PROVIDERS_HOST: z.string().trim().min(1).default('127.0.0.1'),
  MOCK_ADMIN_TOKEN: z.string().trim().min(1).default('dev-admin'),
  MOCK_OPERATOR_CALLBACK_URL: z.url().default('http://127.0.0.1:3001/mock'),
  MOCK_SEED: z.string().trim().min(1).default('openora-mock'),
  MOCK_AUTOPLAY: envFlag,
  MOCK_CALLBACK_TIMEOUT_MS: z.coerce.number().int().min(1).max(60_000).default(3000),
  MOCK_CALLBACK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  MOCK_MAX_ROUNDS: z.coerce.number().int().min(1).max(1_000_000).default(50_000),
  MOCK_ALLOW_PROD: envFlag,
});

export type MockProvidersConfig = {
  readonly host: string;
  readonly port: number;
  readonly adminToken: string;
  readonly operatorCallbackUrl: string;
  readonly seed: string;
  readonly autoplay: boolean;
  readonly callbackTimeoutMs: number;
  readonly callbackMaxAttempts: number;
  readonly maxRounds: number;
  readonly providerSecrets: Readonly<Record<ProviderId, string>>;
};

const secretFor = (
  providerId: ProviderId,
  env: Readonly<Record<string, string | undefined>>,
): string => env[providerVariant(providerId).secretEnvVar] ?? `mock-secret-${providerId}`;

export const loadConfig = (
  env: Readonly<Record<string, string | undefined>>,
): MockProvidersConfig => {
  const parsed = EnvSchema.parse(env);
  if (parsed.NODE_ENV === 'production' && !parsed.MOCK_ALLOW_PROD) {
    throw new Error('mock game providers refuse to start in production without MOCK_ALLOW_PROD');
  }
  return {
    host: parsed.MOCK_PROVIDERS_HOST,
    port: parsed.MOCK_PROVIDERS_PORT,
    adminToken: parsed.MOCK_ADMIN_TOKEN,
    operatorCallbackUrl: parsed.MOCK_OPERATOR_CALLBACK_URL,
    seed: parsed.MOCK_SEED,
    autoplay: parsed.MOCK_AUTOPLAY,
    callbackTimeoutMs: parsed.MOCK_CALLBACK_TIMEOUT_MS,
    callbackMaxAttempts: parsed.MOCK_CALLBACK_MAX_ATTEMPTS,
    maxRounds: parsed.MOCK_MAX_ROUNDS,
    providerSecrets: {
      'studio-a': secretFor('studio-a', env),
      'studio-b': secretFor('studio-b', env),
      'studio-c': secretFor('studio-c', env),
      'studio-d': secretFor('studio-d', env),
      'studio-e': secretFor('studio-e', env),
      'studio-f': secretFor('studio-f', env),
      'studio-g': secretFor('studio-g', env),
      'studio-h': secretFor('studio-h', env),
      'studio-i': secretFor('studio-i', env),
      'studio-j': secretFor('studio-j', env),
    },
  };
};
