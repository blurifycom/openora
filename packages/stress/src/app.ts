import { resolve } from 'node:path';
import { createApp, loadExtensions } from '@openora/core/server';
import { defineIgamingConfig } from '@openora/core/contracts';
import { account, session, twoFactor, user, verification } from '@openora/core/pam/schema/identity';
import { PORT, REPO_ROOT } from './config.ts';

const STRESS_ENVIRONMENT = {
  id: 'stress-environment',
  path: resolve(import.meta.dirname, 'plugins/stress-environment-plugin.ts'),
};

const igaming = defineIgamingConfig({
  branding: {
    name: 'Openora Stress',
    themePreset: 'midnightSapphire',
    supportEmail: 'support@stress.example',
  },
  currencies: ['USD', 'EUR'],
  jurisdictions: ['PL'],
  blockedCountries: [],
  limits: { maxDepositPerDay: 1_000_000, maxStakePerBet: 1000, sessionReminderMinutes: 60 },
  providers: { payment: 'mock' },
});

export async function bootStressApp(databaseUrl: string) {
  process.env['EXTENSIONS_CONFIG'] ??= resolve(REPO_ROOT, 'extensions.config.ts');
  return createApp({
    plugins: [...(await loadExtensions()), STRESS_ENVIRONMENT],
    service: null,
    authSchema: { user, session, account, verification, twoFactor },
    igaming,
    port: PORT,
    cors: false,
    databaseUrl,
  });
}
