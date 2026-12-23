import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BASE_URL, OUTPUT_DIR, PORT, REDIS_URL } from './config.ts';

const SIGNING_KEY_FILE = resolve(OUTPUT_DIR, 'signing-key');

function signingKey(): string {
  if (!existsSync(SIGNING_KEY_FILE)) {
    mkdirSync(OUTPUT_DIR, { recursive: true });
    writeFileSync(SIGNING_KEY_FILE, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(SIGNING_KEY_FILE, 'utf8');
}

export function serverEnv(databaseUrl: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DATABASE_URL: databaseUrl,
    REDIS_URL,
    PORT_API: String(PORT),
    BETTER_AUTH_URL: BASE_URL,
    AUTH_BASE_URL: BASE_URL,
    BETTER_AUTH_SECRET: signingKey(),
    AUTH_SECRET: signingKey(),
    WITHDRAWAL_PIN_HMAC_SECRET: signingKey(),
    DATABASE_POOL_MAX: process.env['DATABASE_POOL_MAX'] ?? '20',
    LOG_LEVEL: process.env['LOG_LEVEL'] ?? 'warn',
    OPENORA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
  };
}
