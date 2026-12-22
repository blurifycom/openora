import type { JobQueueAdapter } from '@openora/core/contracts';
import {
  SPORTSBOOK_RECONCILE_CRON,
  SPORTSBOOK_RECONCILE_QUEUE,
  SportsbookReconcileJobSchema,
} from '../contract/index.js';
import { runReconcile } from '../service/finding/run-reconcile.js';
import { logger } from '../service/session/logger.js';
import { retryProviderRevokes } from '../service/session/retry-provider-revokes.js';
import { revokeIneligibleSessions } from '../service/session/revoke-ineligible-sessions.js';
import type { SportsbookPluginContext, SportsbookWiring } from './shared.js';

async function runReconcilePass(services: SportsbookWiring) {
  const built = services.built();
  if (!built) {
    throw new Error('sportsbook reconcile: service not constructed yet');
  }
  const [summary, ineligible, revokes] = await Promise.allSettled([
    runReconcile(built.reconcile),
    revokeIneligibleSessions(built.sessions),
    retryProviderRevokes(built.sessions),
  ]);
  if (summary.status === 'rejected') {
    throw summary.reason;
  }
  if (ineligible.status === 'rejected') {
    throw ineligible.reason;
  }
  if (revokes.status === 'rejected') {
    throw revokes.reason;
  }
  logger.info(
    { ...summary.value, ineligibleRevoked: ineligible.value, revokesRetried: revokes.value },
    'sportsbook reconcile pass done',
  );
}

export function wireReconcile(ctx: SportsbookPluginContext, services: SportsbookWiring) {
  ctx.jobs.worker({
    queue: SPORTSBOOK_RECONCILE_QUEUE,
    schema: SportsbookReconcileJobSchema,
    handler: () => runReconcilePass(services),
    onDeadLetter: (jobCtx, error) => {
      logger.error({ err: error, jobId: jobCtx.id }, 'sportsbook reconcile pass failed');
    },
  });
}

export function scheduleReconcile(jobs: JobQueueAdapter) {
  void jobs
    .schedule(
      SPORTSBOOK_RECONCILE_QUEUE,
      'sportsbook-reconcile.cron',
      {},
      { cron: SPORTSBOOK_RECONCILE_CRON },
    )
    .catch((err: unknown) => logger.error({ err }, 'sportsbook reconcile schedule failed'));
}
