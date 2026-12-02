import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JOB_QUEUE, queue } from '@openora/core/contracts';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, type E2e } from '../index.js';
import { observationsFor } from '../observed-scheduled-jobs.js';

const POLL_MS = 50;
const POLL_TIMEOUT_MS = 15_000;

async function eventually(reached: () => boolean): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!reached()) {
    if (Date.now() >= deadline) {
      throw new Error(`condition not met within ${POLL_TIMEOUT_MS}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

describe('scheduled job observer bound by an overlay', () => {
  let e2e: E2e;

  beforeAll(async () => {
    e2e = await bootE2e({
      plugins: [
        ...(await loadExtensions()),
        {
          id: 'testing-scheduled-job-observer',
          path: fileURLToPath(new URL('../test-scheduled-job-observer-plugin.ts', import.meta.url)),
        },
      ],
      seed: false,
    });
  });

  afterAll(async () => {
    await closeE2e(e2e);
  });

  it('reports registration, start and success of a scheduled run to the overlay observer', async () => {
    const jobs = e2e.app.container.get(JOB_QUEUE);
    const name = queue(`observer-e2e-${randomUUID().slice(0, 8)}`);
    const scheduleId = `sweep-${randomUUID().slice(0, 8)}`;
    jobs.registerWorker({
      queue: name,
      schema: { parse: (data: unknown) => data },
      handler: () => undefined,
    });

    try {
      await jobs.schedule(name, scheduleId, {}, { everyMs: 200 });
      await eventually(() => observationsFor(scheduleId).some((o) => o.hook === 'onSuccess'));
    } finally {
      await jobs.unschedule(name, scheduleId);
    }

    const hooks = observationsFor(scheduleId).map((o) => o.hook);
    expect(hooks[0]).toBe('onScheduled');
    expect(hooks.indexOf('onStart')).toBeLessThan(hooks.indexOf('onSuccess'));
    expect(hooks).not.toContain('onFailure');
  });
});
