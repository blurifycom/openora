import { ORPCError } from '@orpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logError = vi.fn();

vi.mock('../../kernel/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../kernel/index.js')>()),
  createLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

const { reportServerFault } = await import('../create-app.js');
const { InternalApiError, upstreamDownAs503 } = await import('../internal-client.js');

describe('reportServerFault', () => {
  beforeEach(() => {
    logError.mockClear();
  });

  it('skips a SERVICE_UNAVAILABLE thrown on purpose without a cause', () => {
    reportServerFault(new ORPCError('SERVICE_UNAVAILABLE'));

    expect(logError).not.toHaveBeenCalled();
  });

  it('reports an upstream timeout mapped to 503 with its cause', () => {
    const timeout = new InternalApiError('timeout', 'identity timed out');

    reportServerFault(upstreamDownAs503(timeout));

    expect(logError).toHaveBeenCalledWith({ err: timeout }, 'unhandled error');
  });

  it('reports an internal server error', () => {
    reportServerFault(new ORPCError('INTERNAL_SERVER_ERROR'));

    expect(logError).toHaveBeenCalledOnce();
  });

  it('skips client errors', () => {
    reportServerFault(new ORPCError('NOT_FOUND'));

    expect(logError).not.toHaveBeenCalled();
  });
});
