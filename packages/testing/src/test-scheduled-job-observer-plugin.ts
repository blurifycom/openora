import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { SCHEDULED_JOB_OBSERVER } from '@openora/core/contracts';
import { recordObservation } from './observed-scheduled-jobs.js';

export default {
  id: 'testing-scheduled-job-observer',
  register(ctx) {
    ctx.provide(SCHEDULED_JOB_OBSERVER, () => ({
      onScheduled: (schedule) =>
        recordObservation({ hook: 'onScheduled', scheduleId: schedule.scheduleId }),
      onStart: (schedule) => {
        recordObservation({ hook: 'onStart', scheduleId: schedule.scheduleId });
        return schedule.scheduleId;
      },
      onSuccess: async (handle) => {
        recordObservation({ hook: 'onSuccess', scheduleId: String(handle) });
      },
      onFailure: async (handle) => {
        recordObservation({ hook: 'onFailure', scheduleId: String(handle) });
      },
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
