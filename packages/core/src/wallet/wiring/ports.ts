import { DRIZZLE, EVENT_BUS, optionalPort } from '@openora/core/server';
import {
  ADMIN_WALLET_REPORTING,
  AUDIT_WRITER,
  BONUS_GRANTS,
  BONUS_WAGERING,
  DEFAULT_PAYMENT_PROVIDER,
  EXCHANGE_RATE_READER,
  GAMING_COMMANDS,
  IDENTITY_READER,
  LEDGER_API_V1,
  LEDGER_PLAY_ELIGIBILITY,
  MONEY_REPORTING,
  PAYMENT_ADAPTER,
  PAYMENT_PROVIDERS,
  PAYMENT_WEBHOOK_VERIFIER,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY_PROJECTION,
  RG_LIMITS,
  RG_LIMIT_LEDGER,
  SPORTSBOOK_LEDGER,
  WALLET_ASSET_CATALOG,
  WALLET_COMMANDS,
  WALLET_READER,
  resolveExchangeRatePivot,
} from '@openora/core/contracts';
import * as z from 'zod';
import { createMockPaymentAdapter } from '../adapters/mock/create-mock-payment-adapter.js';
import { createHmacPaymentWebhookVerifier } from '../adapters/create-hmac-payment-webhook-verifier.js';
import { createWalletAssetCatalog } from '../adapters/create-wallet-asset-catalog.js';
import { createAdminWalletReporting } from '../admin-reporting.js';
import { createWalletCommands } from '../service/commands/create-wallet-commands.js';
import { createLedgerApi } from '../service/ledger-api/create-ledger-api.js';
import { createWalletReader } from '../service/reader/create-wallet-reader.js';
import { createMoneyReporting } from '../service/reporting/create-money-reporting.js';
import { bonusFundLocksOf, type WalletPluginContext } from './shared.js';
import { type WalletServices } from './services.js';

export function providePaymentPorts(ctx: WalletPluginContext) {
  ctx.provide(PAYMENT_ADAPTER, () => createMockPaymentAdapter());
  ctx.provide(PAYMENT_WEBHOOK_VERIFIER, () => {
    const webhookSecret = z
      .string()
      .min(1)
      .optional()
      .parse(process.env.PAYMENT_WEBHOOK_SECRET || undefined);
    return createHmacPaymentWebhookVerifier(webhookSecret);
  });
  ctx.provide(PAYMENT_PROVIDERS, (c) => ({
    get: (name: string) =>
      name === DEFAULT_PAYMENT_PROVIDER
        ? { adapter: c.get(PAYMENT_ADAPTER), webhookVerifier: c.get(PAYMENT_WEBHOOK_VERIFIER) }
        : null,
    names: () => [DEFAULT_PAYMENT_PROVIDER],
  }));
}

export function provideLedgerPorts(ctx: WalletPluginContext, services: WalletServices) {
  ctx.provideSealed(LEDGER_PLAY_ELIGIBILITY, services.playEligibility.of);
  ctx.provideSealed(PLAY_ELIGIBILITY_PROJECTION, services.playEligibility.of);
  ctx.provideSealed(RG_LIMITS, services.rgLimits.of);
  ctx.provideSealed(RG_LIMIT_LEDGER, services.rgLimits.of);
  ctx.provide(WALLET_COMMANDS, (c) =>
    createWalletCommands(c.get(LEDGER_PLAY_ELIGIBILITY), c.get(AUDIT_WRITER), {
      platformConfig: optionalPort(c, PLATFORM_CONFIG),
      rgLimits: c.get(RG_LIMITS),
      bonusWagering: optionalPort(c, BONUS_WAGERING),
      bonusGrants: optionalPort(c, BONUS_GRANTS),
      bonusFundLocks: bonusFundLocksOf(c),
      identityReader: c.get(IDENTITY_READER),
      turnover: () => services.turnover.of(c),
    }),
  );
  ctx.provide(LEDGER_API_V1, (c) =>
    createLedgerApi({
      drizzle: c.get(DRIZZLE),
      events: c.get(EVENT_BUS),
      walletCommands: c.get(WALLET_COMMANDS),
      identityReader: c.get(IDENTITY_READER),
      gamingCommands: () => c.get(GAMING_COMMANDS),
      sportsbookLedger: () => c.get(SPORTSBOOK_LEDGER),
    }),
  );
  ctx.provide(WALLET_READER, (c) =>
    createWalletReader({
      drizzle: c.get(DRIZZLE),
      defaultCurrency: optionalPort(c, PLATFORM_CONFIG)?.wallet?.defaultCurrency,
      exchangeRateReader: optionalPort(c, EXCHANGE_RATE_READER),
      pivotCurrency: resolveExchangeRatePivot(optionalPort(c, PLATFORM_CONFIG)?.exchangeRate),
      turnover: () => services.turnover.of(c),
    }),
  );
  ctx.provide(ADMIN_WALLET_REPORTING, (c) => createAdminWalletReporting(c.get(DRIZZLE)));
  ctx.provide(MONEY_REPORTING, (c) => createMoneyReporting(c.get(DRIZZLE)));
  ctx.provide(WALLET_ASSET_CATALOG, (c) => createWalletAssetCatalog(c.get(DRIZZLE)));
}
