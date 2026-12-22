import { DRIZZLE, type CoreTokenCatalog, type Plugin } from '@openora/core/server';
import {
  ADDRESS_BLOCKLIST,
  BONUS_FUND_LOCKS,
  KYC_WITHDRAWAL_POLICY,
  PLAYER_TAGS,
  PLAY_ELIGIBILITY_SOURCE,
  RG_LIMITS_SOURCE,
  WITHDRAWAL_SECURITY,
} from '@openora/core/contracts';
import { createInternalMoneyPortsRouter } from './router/internal-money-ports.router.js';
import { wireWalletAgentTools } from './wiring/agent.js';
import { wireWalletEvents } from './wiring/events.js';
import { wireJobs } from './wiring/jobs.js';
import { provideLedgerPorts, providePaymentPorts } from './wiring/ports.js';
import { walletRouterOf } from './wiring/router.js';
import { createWalletServices, readLedgerConfig } from './wiring/services.js';

export default {
  id: 'wallet',
  dependsOn: ['identity', 'audit'],
  requiresPorts: [WITHDRAWAL_SECURITY, PLAYER_TAGS, KYC_WITHDRAWAL_POLICY],
  optionalPorts: [
    {
      port: PLAY_ELIGIBILITY_SOURCE,
      without: 'reconciliation never compares the play eligibility projection with identity',
    },
    {
      port: RG_LIMITS_SOURCE,
      without: 'reconciliation never compares the limits projection with compliance',
    },
    {
      port: ADDRESS_BLOCKLIST,
      without: 'a withdrawal request and a new deposit address are not refused by address',
    },
    {
      port: BONUS_FUND_LOCKS,
      without:
        "no bonus locks real money and a withdrawal forfeits only through BONUS_LIFECYCLE; 'block' mode fails the boot",
    },
  ],
  register(ctx) {
    const { moneyPortsCallers, projection } = readLedgerConfig();
    const services = createWalletServices(projection);
    wireWalletEvents(ctx, services);
    wireWalletAgentTools(ctx, services);
    wireJobs(ctx, services);
    providePaymentPorts(ctx);
    provideLedgerPorts(ctx, services);
    ctx.routers.addInternal('money', (c) =>
      createInternalMoneyPortsRouter(
        (token) => c.get(token as CoreTokenCatalog[keyof CoreTokenCatalog]),
        c.get(DRIZZLE).db,
        moneyPortsCallers,
      ),
    );
    ctx.routers.add('wallet', (c, options) => walletRouterOf(c, { services, options }));
  },
} as const satisfies Plugin<CoreTokenCatalog>;
