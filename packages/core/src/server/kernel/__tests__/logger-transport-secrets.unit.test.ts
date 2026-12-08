import { afterEach, describe, expect, it, vi } from 'vitest';

const lines: string[] = [];

vi.mock('pino', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pino')>();
  const capture = { write: (line: string) => void lines.push(line) };
  return {
    ...actual,
    pino: Object.assign(
      (options: Parameters<typeof actual.pino>[0]) => actual.pino(options, capture),
      actual.pino,
    ),
  };
});

const { createLogger } = await import('../logger.js');
const { setErrorReporter } = await import('../error-reporter.js');

const apiKey = 'vendor-api-key-value';
const bearer = 'Bearer vendor-signed-jwt';
const sessionCookie = 'sid=vendor-session';

function vendorHttpError() {
  const config = {
    method: 'post',
    url: 'https://vendor.example/v1/transactions',
    headers: { 'X-API-Key': apiKey, Authorization: bearer, 'Content-Type': 'application/json' },
  };
  return Object.assign(new Error('Request failed with status code 400'), {
    code: 'ERR_BAD_REQUEST',
    config,
    request: { _header: `POST /v1/transactions\r\nX-API-Key: ${apiKey}\r\n` },
    response: {
      status: 400,
      data: { code: 1427, message: 'insufficient funds' },
      headers: { 'set-cookie': sessionCookie, 'content-type': 'application/json' },
      config,
    },
  });
}

afterEach(() => {
  lines.length = 0;
  setErrorReporter(undefined);
});

describe('logger err serializer', () => {
  it('drops vendor credentials from a logged http client error and keeps the diagnosis', () => {
    createLogger('payment').error({ err: vendorHttpError() }, 'withdrawal outcome unknown');

    const output = lines.join('');
    expect(output).not.toContain(apiKey);
    expect(output).not.toContain(bearer);
    expect(output).not.toContain(sessionCookie);
    expect(JSON.parse(output)).toMatchObject({
      err: {
        message: 'Request failed with status code 400',
        code: 'ERR_BAD_REQUEST',
        config: { url: 'https://vendor.example/v1/transactions', headers: '[redacted]' },
        request: '[redacted]',
        response: {
          status: 400,
          data: { code: 1427, message: 'insufficient funds' },
          headers: { 'set-cookie': '[redacted]', 'content-type': 'application/json' },
          config: '[redacted]',
        },
      },
    });
  });

  it('drops vendor credentials from a reported error whose cause is the http client error', () => {
    const reported: unknown[] = [];
    setErrorReporter((error) => void reported.push(error));
    const wrapped = new Error('payout dispatch failed', { cause: vendorHttpError() });

    createLogger('payment').error({ err: wrapped }, 'withdrawal outcome unknown');

    expect(reported).toMatchObject([
      {
        message: 'payout dispatch failed',
        cause: { config: { headers: '[redacted]' }, request: '[redacted]' },
      },
    ]);
  });

  it('drops vendor credentials from the error handed to the error reporter', () => {
    const reported: unknown[] = [];
    setErrorReporter((error) => void reported.push(error));

    createLogger('payment').error({ err: vendorHttpError() }, 'withdrawal outcome unknown');

    expect(reported).toHaveLength(1);
    const serialized = JSON.stringify(reported[0], Object.getOwnPropertyNames(reported[0]));
    expect(serialized).not.toContain(apiKey);
    expect(serialized).not.toContain(bearer);
    expect(reported[0]).toMatchObject({
      message: 'Request failed with status code 400',
      config: { headers: '[redacted]' },
      request: '[redacted]',
      response: { status: 400, config: '[redacted]' },
    });
  });
});
