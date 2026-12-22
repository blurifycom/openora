import { type AdminGuard, requireAdmin } from '@openora/core/server';
import { randomUUID } from 'node:crypto';
import { CUSTODY_SWEEP_QUEUE } from '../service/custody-sweep/custody-sweep-queue.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

export function custodySweepRouter(
  os: WalletOs,
  { jobQueue }: WalletGroupDeps,
  adminGuard: AdminGuard,
) {
  return {
    custody: {
      sweep: {
        run: os.custody.sweep.run
          .use(requireAdmin(adminGuard, 'wallet-custody', 'run'))
          .handler(async () => {
            const runId = randomUUID();
            await jobQueue.enqueue(CUSTODY_SWEEP_QUEUE, { runId });
            return { runId };
          }),
      },
    },
  };
}
