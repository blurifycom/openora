import { oc } from '@orpc/contract';
import { JobRunResultSchema } from './shared.js';

export const custodySweepContract = {
  custody: {
    sweep: {
      run: oc
        .route({
          method: 'POST',
          path: '/wallet/custody/sweep/run',
          summary: 'Enqueue a custody sweep cycle',
        })
        .output(JobRunResultSchema),
    },
  },
};
