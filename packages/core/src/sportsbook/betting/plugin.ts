import { ADMIN_GUARD, type CoreTokenCatalog, type Plugin } from '@openora/core/server';
import {
  IDENTITY_READER,
  JOB_QUEUE,
  LEDGER_PLAY_ELIGIBILITY,
  SPORTSBOOK_LEDGER,
  WALLET_COMMANDS,
  WALLET_READER,
} from '@openora/core/contracts';
import { createSportsbookRouter } from './router/index.js';
import { makeSportsbookLedger, wireBetTools } from './wiring/bet.js';
import { wireDebtTools } from './wiring/debt.js';
import { scheduleReconcile, wireReconcile } from './wiring/finding.js';
import { wireReportTools } from './wiring/report.js';
import { wireRgRevoke } from './wiring/session.js';
import { wireSportsbookServices } from './wiring/shared.js';

export default {
  id: 'betting',
  requiresPorts: [LEDGER_PLAY_ELIGIBILITY, IDENTITY_READER, WALLET_COMMANDS, WALLET_READER],
  dependsOn: ['wallet', 'audit', 'identity'],
  register(ctx) {
    const services = wireSportsbookServices();

    ctx.provide(SPORTSBOOK_LEDGER, (c) => makeSportsbookLedger(services.make(c).ledger));

    wireReportTools(ctx);
    wireDebtTools(ctx);
    wireBetTools(ctx);
    const rgRevoke = wireRgRevoke(ctx, services);
    wireReconcile(ctx, services);

    ctx.routers.add('sportsbook', (c, options) => {
      const jobs = c.get(JOB_QUEUE);
      rgRevoke.bindJobs(jobs);
      if (options?.mounted !== false) {
        scheduleReconcile(jobs);
      }
      return createSportsbookRouter({ ...services.make(c), adminGuard: c.get(ADMIN_GUARD) });
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
