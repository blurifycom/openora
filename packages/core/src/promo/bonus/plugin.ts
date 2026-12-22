import {
  AUDIT_WRITER,
  BONUS_DEPOSITS,
  BONUS_FUND_LOCKS,
  BONUS_GRANTS,
  BONUS_GRANT_LEDGER,
  BONUS_LIFECYCLE,
  BONUS_WAGERING,
  EXCHANGE_RATE_READER,
  GEO_CHECK_COMMANDS,
  IDENTITY_READER,
  JOB_QUEUE,
  PLAY_ELIGIBILITY,
  REALTIME_TRANSPORT,
  WAGER_TRACKING,
} from '@openora/core/contracts';
import { EVENT_BUS, optionalPort, type CoreTokenCatalog, type Plugin } from '@openora/core/server';
import { bonusGrantLedger } from './service/grant/list-grants.js';
import { createBonusRouter } from './router/index.js';
import { bonusFundLockPort, wireBalanceSignals } from './wiring/funds.js';
import {
  bonusGrantPort,
  createBonusLifecyclePort,
  grantDepsOf,
  lazyGrantLifecycle,
  registerGrantTools,
  scheduleGrantExpiry,
  wireGrantClosing,
} from './wiring/grant.js';
import { bonusDepositPort, offerDepsOf } from './wiring/offer.js';
import { bonusRouterDepsOf } from './wiring/router.js';
import { bonusConfigOf } from './wiring/shared.js';
import { bonusWageringPort } from './wiring/wagering.js';

export default {
  id: 'bonus',
  dependsOn: ['audit'],
  requiresPorts: [PLAY_ELIGIBILITY, IDENTITY_READER],
  optionalPorts: [
    {
      port: EXCHANGE_RATE_READER,
      without:
        'a grant in a currency other than USD has no dust threshold, and an all-currencies offer grants only on USD deposits',
    },
  ],
  controlPorts: [
    {
      port: GEO_CHECK_COMMANDS,
      without: 'public offers are listed to visitors from refused countries',
      boundBy: 'compliance',
    },
  ],
  register(ctx) {
    const lifecycle = lazyGrantLifecycle();

    ctx.provide(BONUS_GRANTS, (c) => bonusGrantPort(grantDepsOf(c)));
    ctx.provide(BONUS_GRANT_LEDGER, () => bonusGrantLedger);
    registerGrantTools(ctx);
    ctx.provideSealed(BONUS_WAGERING, (c) =>
      bonusWageringPort({
        audit: c.get(AUDIT_WRITER),
        wagerTracking: optionalPort(c, WAGER_TRACKING),
      }),
    );
    ctx.provide(BONUS_DEPOSITS, (c) => bonusDepositPort(offerDepsOf(c), c.get(EVENT_BUS)));
    ctx.provide(BONUS_LIFECYCLE, (c) => createBonusLifecyclePort(lifecycle.resolve(c)));
    ctx.provideSealed(BONUS_FUND_LOCKS, (c) =>
      bonusFundLockPort({ lifecycle: lifecycle.resolve(c), settings: bonusConfigOf(c) }),
    );
    const bindRealtime = wireBalanceSignals(ctx);
    const bindJobs = wireGrantClosing(ctx, lifecycle.current);

    ctx.routers.add('promo-bonus', (c, options) => {
      const jobs = c.get(JOB_QUEUE);
      bindJobs(jobs);
      bindRealtime(c.get(REALTIME_TRANSPORT));
      if (options?.mounted !== false) {
        scheduleGrantExpiry(jobs);
      }
      return createBonusRouter(bonusRouterDepsOf(c, lifecycle.resolve(c)));
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
