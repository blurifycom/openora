import * as z from 'zod';
import { queue, UuidSchema } from '@openora/core/contracts';

export const CUSTODY_SWEEP_JOB_NAME = 'wallet-custody-sweep';

export const CUSTODY_SWEEP_QUEUE = queue('wallet.custody-sweep');

export const CustodySweepJobPayloadSchema = z.object({ runId: UuidSchema.optional() });
