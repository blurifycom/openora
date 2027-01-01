import { ORPCError, os } from '@orpc/server';
import { OpenAPIHandler } from '@orpc/openapi/fetch';
import '@orpc/openapi/extensions/route';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logError = vi.fn();

vi.mock('../../kernel/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../kernel/index.js')>()),
  createLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

const { handlerDefaults, openApiSpec } = await import('../create-app.js');

const answerTo = async (error: unknown) => {
  const fail = os.route({ method: 'GET', path: '/fail' }).handler(() => {
    throw error;
  });
  const handler = new OpenAPIHandler({ fail }, handlerDefaults);
  const { response } = await handler.handle(new Request('http://api.test/fail'));
  return { status: response?.status, body: await response?.json() };
};

describe('handlerDefaults', () => {
  beforeEach(() => {
    logError.mockClear();
  });

  it('answers a code outside the standard set with 500 and reports it', async () => {
    const error = new ORPCError('AN_OVERLAY_CODE', { message: 'broken', data: { step: 2 } });

    expect(await answerTo(error)).toEqual({
      status: 500,
      body: {
        defined: false,
        code: 'AN_OVERLAY_CODE',
        status: 500,
        message: 'broken',
        data: { step: 2 },
      },
    });
    expect(logError).toHaveBeenCalledWith({ err: error }, 'unhandled error');
  });

  it('keeps a standard code on its own status and out of the error log', async () => {
    expect(await answerTo(new ORPCError('CONFLICT'))).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT', status: 409 },
    });
    expect(logError).not.toHaveBeenCalled();
  });
});

describe('openApiSpec', () => {
  it('documents the status field of a typed error', async () => {
    const list = os
      .route({ method: 'GET', path: '/list' })
      .errors({ CONFLICT: {} })
      .handler(() => 'ok');

    const spec = await openApiSpec({ list });

    expect(spec.paths?.['/list']?.get?.responses?.['409']).toMatchObject({
      content: {
        'application/json': {
          schema: {
            allOf: [
              expect.anything(),
              { properties: { status: { const: 409 } }, required: ['status'] },
            ],
          },
        },
      },
    });
  });
});
