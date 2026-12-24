import {
  createLogger,
  type CoreTokenCatalog,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import { createCell, JOB_QUEUE } from '@openora/core/contracts';
import {
  LAUNCH_ANSWER_WAIT_MS,
  UNANSWERED_LAUNCH_INTERVAL_MS,
  UNANSWERED_LAUNCH_QUEUE,
  UnansweredLaunchJobSchema,
} from '../contract/index.js';
import { reportUnansweredLaunches } from '../service/round/report-unanswered-launches.js';
import type { GamingDeps } from '../service/shared/deps.js';

const logger = createLogger('gaming');

export function wireUnansweredLaunches(
  ctx: PluginContext<CoreTokenCatalog>,
  gaming: (c: TypedContainer<CoreTokenCatalog>) => GamingDeps,
) {
  const deps = createCell<GamingDeps | undefined>(undefined);

  ctx.jobs.worker({
    queue: UNANSWERED_LAUNCH_QUEUE,
    schema: UnansweredLaunchJobSchema,
    handler: async () => {
      const bound = deps.get();
      if (!bound) {
        throw new Error('gaming: launch check not constructed yet');
      }
      const { reported } = await reportUnansweredLaunches(bound, {
        startedBefore: new Date(Date.now() - LAUNCH_ANSWER_WAIT_MS),
      });
      if (reported > 0) {
        logger.warn({ reported }, 'gaming: launches with no provider answer filed for staff');
      }
    },
  });

  return (c: TypedContainer<CoreTokenCatalog>, schedules: boolean) => {
    deps.set(gaming(c));
    if (schedules) {
      void c
        .get(JOB_QUEUE)
        .schedule(
          UNANSWERED_LAUNCH_QUEUE,
          'gaming-unanswered-launch-report',
          {},
          { everyMs: UNANSWERED_LAUNCH_INTERVAL_MS },
        )
        .catch((err: unknown) => {
          logger.error({ err }, 'gaming: launch check schedule failed');
        });
    }
  };
}
