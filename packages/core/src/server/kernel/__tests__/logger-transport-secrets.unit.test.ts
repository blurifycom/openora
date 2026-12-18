import { afterEach, describe, expect, it, vi } from 'vitest';
import { capturedLogLines as lines } from '../../../testing/log-capture.js';

vi.mock('pino', async (importOriginal) =>
  (await import('../../../testing/log-capture.js')).capturingPino(await importOriginal()),
);

const { createLogger } = await import('../logger.js');
const { setErrorReporter } = await import('../error-reporter.js');

const apiKey = 'vendor-api-key-value';
const bearer = 'Bearer vendor-signed-jwt';
const sessionCookie = 'sid=vendor-session';
const basicPassword = 'vendor-basic-password';

function vendorHttpError() {
  const config = {
    method: 'post',
    url: 'https://vendor.example/v1/transactions',
    auth: { username: 'vendor', password: basicPassword },
    proxy: { host: 'proxy.vendor.example', auth: { username: 'egress', password: basicPassword } },
    httpsAgent: { sockets: { vendor: [{ _httpMessage: { _header: `X-API-Key: ${apiKey}` } }] } },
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
    expect(output).not.toContain(basicPassword);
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

  it('logs an error whose fields throw when read', () => {
    const err = vendorHttpError();
    Object.defineProperty(err.response, 'data', {
      enumerable: true,
      get: () => {
        throw new Error('stream already consumed');
      },
    });

    createLogger('payment').error({ err }, 'withdrawal outcome unknown');

    expect(lines.join('')).not.toContain(apiKey);
    expect(JSON.parse(lines.join(''))).toMatchObject({ msg: 'withdrawal outcome unknown' });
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
