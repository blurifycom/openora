import { oc } from '@orpc/contract';
import * as z from 'zod';

export const healthContract = {
  ping: oc
    .route({ method: 'GET', path: '/health' })
    .output(z.object({ status: z.literal('ok'), timestamp: z.string() })),
};

export const READINESS_CHECK_NAMES = ['database', 'cache', 'jobQueue'] as const;

export const livenessSchema = z.object({ status: z.literal('ok') });

export const readinessCheckSchema = z.enum(['ok', 'fail']);

export const readinessSchema = z.object({
  status: z.enum(['ok', 'unavailable']),
  checks: z.partialRecord(z.enum(READINESS_CHECK_NAMES), readinessCheckSchema),
});

export type Liveness = z.infer<typeof livenessSchema>;
export type Readiness = z.infer<typeof readinessSchema>;
