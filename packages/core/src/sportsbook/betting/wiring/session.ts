import { createCell, type JobQueueAdapter } from '@openora/core/contracts';
import {
  SPORTSBOOK_RG_REVOKE_QUEUE,
  SPORTSBOOK_RG_REVOKE_TRIGGERS,
  SportsbookRgRevokeJobSchema,
} from '../contract/index.js';
import { logger } from '../service/session/logger.js';
import { revokeSportsbookSessions } from '../service/session/revoke-sportsbook-sessions.js';
import type { SportsbookPluginContext, SportsbookWiring } from './shared.js';

const RG_REVOKE_RETRY = { attempts: 5, backoff: { type: 'exponential', delayMs: 1000 } } as const;

export function wireRgRevoke(ctx: SportsbookPluginContext, services: SportsbookWiring) {
  const jobs = createCell<JobQueueAdapter | null>(null);

  for (const topic of SPORTSBOOK_RG_REVOKE_TRIGGERS) {
    ctx.events.on(topic, async ({ userId }, envelope) => {
      const queue = jobs.get();
      if (!queue) {
        throw new Error('sportsbook RG revoke: job queue not resolved yet');
      }
      await queue.enqueue(
        SPORTSBOOK_RG_REVOKE_QUEUE,
        { userId, trigger: topic },
        {
          ...RG_REVOKE_RETRY,
          ...(envelope ? { idempotencyKey: `sportsbook-rg-revoke:${envelope.eventId}` } : {}),
        },
      );
    });
  }

  ctx.jobs.worker({
    queue: SPORTSBOOK_RG_REVOKE_QUEUE,
    schema: SportsbookRgRevokeJobSchema,
    handler: async ({ payload }) => {
      const built = services.built();
      if (!built) {
        throw new Error('sportsbook RG revoke: service not constructed yet');
      }
      await revokeSportsbookSessions(built.sessions, payload.userId, payload.trigger);
    },
    onDeadLetter: (jobCtx, error) => {
      logger.error({ err: error, jobId: jobCtx.id }, 'sportsbook: RG session revoke failed');
    },
  });

  return {
    bindJobs: (queue: JobQueueAdapter) => {
      jobs.set(queue);
    },
  };
}
