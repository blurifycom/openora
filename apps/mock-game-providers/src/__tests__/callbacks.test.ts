import { describe, expect, it } from 'vitest';
import { createMockProvidersApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createLogger, silentLogger } from '../logger.js';
import { providerVariant } from '../variants.js';
import {
  adminHeaders,
  CALLBACK_MAX_ATTEMPTS,
  createTestApp,
  driveSession,
  fetchApp,
  jsonOf,
  launchSession,
  providerSecretFor,
  setFaultsFor,
  startReceiver,
  verifyReferenceCallback,
  type CallbackReceiver,
  type TestApplication,
} from './harness.js';

const variant = providerVariant('studio-a');

const callbacksOf = async (test: TestApplication): Promise<Record<string, unknown>[]> => {
  const body = await jsonOf(
    await fetchApp(test.application.app, 'GET', '/admin/callbacks', { headers: adminHeaders() }),
  );
  const callbacks = body['callbacks'];
  return Array.isArray(callbacks) ? (callbacks as Record<string, unknown>[]) : [];
};

const failuresOf = async (test: TestApplication): Promise<Record<string, unknown>> => {
  const body = await jsonOf(
    await fetchApp(test.application.app, 'GET', '/admin/failures', { headers: adminHeaders() }),
  );
  return body;
};

const withReceiver = async (): Promise<{
  readonly receiver: CallbackReceiver;
  readonly test: TestApplication;
  readonly close: () => Promise<void>;
}> => {
  const receiver = await startReceiver();
  const test = createTestApp(receiver);
  return {
    receiver,
    test,
    close: async () => {
      await test.application.flush();
      await receiver.close();
    },
  };
};

const packetPayload = (body: string): Record<string, unknown> =>
  JSON.parse(body) as Record<string, unknown>;

const refOf = (body: string): string => {
  const value = packetPayload(body)['providerRefId'];
  return typeof value === 'string' ? value : '';
};

describe('callback delivery', () => {
  it('delivers on the first attempt with an idempotency key', async () => {
    const context = await withReceiver();
    try {
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'bet');
      await context.test.application.flush();
      expect(context.receiver.packets).toHaveLength(1);
      const packet = context.receiver.packets[0];
      expect(packet).toBeDefined();
      if (packet === undefined) {
        return;
      }
      expect(packet.headers['x-idempotency-key']).toBe(`studio-a:${session.externalRoundId}:bet`);
      expect(
        verifyReferenceCallback(
          packet,
          providerSecretFor(context.test.config, variant),
          Date.now() / 1000,
        ),
      ).toBe(true);
      const callbacks = await callbacksOf(context.test);
      expect(callbacks[0]?.['attempts']).toBe(1);
      expect(callbacks[0]?.['outcome']).toBe('delivered');
    } finally {
      await context.close();
    }
  });

  it('retries a 5xx and delivers on the third attempt', async () => {
    const context = await withReceiver();
    try {
      context.receiver.statuses.push(500, 500);
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'bet');
      await context.test.application.flush();
      expect(context.receiver.packets).toHaveLength(3);
      const keys = new Set(
        context.receiver.packets.map((packet) => packet.headers['x-idempotency-key']),
      );
      expect(keys.size).toBe(1);
      const callbacks = await callbacksOf(context.test);
      expect(callbacks[0]?.['attempts']).toBe(3);
      expect(callbacks[0]?.['outcome']).toBe('delivered');
    } finally {
      await context.close();
    }
  });

  it('gives up after the attempt budget and records a failure', async () => {
    const context = await withReceiver();
    try {
      context.receiver.statuses.push(500, 500, 500);
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'bet');
      await context.test.application.flush();
      expect(context.receiver.packets).toHaveLength(CALLBACK_MAX_ATTEMPTS);
      const callbacks = await callbacksOf(context.test);
      expect(callbacks[0]?.['attempts']).toBe(CALLBACK_MAX_ATTEMPTS);
      expect(callbacks[0]?.['outcome']).toBe('failed');
      const failures = await failuresOf(context.test);
      expect(failures['count']).toBe(1);
    } finally {
      await context.close();
    }
  });

  it('treats a 4xx reply as permanent and does not retry', async () => {
    const context = await withReceiver();
    try {
      context.receiver.statuses.push(400);
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'bet');
      await context.test.application.flush();
      expect(context.receiver.packets).toHaveLength(1);
      const callbacks = await callbacksOf(context.test);
      expect(callbacks[0]?.['attempts']).toBe(1);
      expect(callbacks[0]?.['outcome']).toBe('rejected');
      const failures = await failuresOf(context.test);
      expect(failures['count']).toBe(1);
    } finally {
      await context.close();
    }
  });

  it('exhausts its budget without a delivery under the timeout fault', async () => {
    const context = await withReceiver();
    try {
      await setFaultsFor(context.test.application, 'studio-a', { callbackTimeout: true });
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'bet');
      await context.test.application.flush();
      expect(context.receiver.packets).toHaveLength(0);
      const callbacks = await callbacksOf(context.test);
      expect(callbacks[0]?.['attempts']).toBe(CALLBACK_MAX_ATTEMPTS);
      expect(callbacks[0]?.['outcome']).toBe('failed');
      expect(callbacks[0]?.['lastError']).toBe('timeout');
    } finally {
      await context.close();
    }
  });

  it('sends a broken signature that the operator rejects under the bad signature fault', async () => {
    const context = await withReceiver();
    try {
      context.receiver.statuses.push(401);
      await setFaultsFor(context.test.application, 'studio-a', { badSignature: true });
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'bet');
      await context.test.application.flush();
      expect(context.receiver.packets).toHaveLength(1);
      const packet = context.receiver.packets[0];
      expect(packet).toBeDefined();
      if (packet === undefined) {
        return;
      }
      expect(
        verifyReferenceCallback(
          packet,
          providerSecretFor(context.test.config, variant),
          Date.now() / 1000,
        ),
      ).toBe(false);
      const callbacks = await callbacksOf(context.test);
      expect(callbacks[0]?.['outcome']).toBe('rejected');
      expect(callbacks[0]?.['attempts']).toBe(1);
    } finally {
      await context.close();
    }
  });

  it('delivers the same callback twice under the duplicate fault', async () => {
    const context = await withReceiver();
    try {
      await setFaultsFor(context.test.application, 'studio-a', { duplicateCallback: true });
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'bet');
      await context.test.application.flush();
      expect(context.receiver.packets).toHaveLength(2);
      const keys = new Set(
        context.receiver.packets.map((packet) => packet.headers['x-idempotency-key']),
      );
      expect(keys.size).toBe(1);
      const secret = providerSecretFor(context.test.config, variant);
      for (const packet of context.receiver.packets) {
        expect(verifyReferenceCallback(packet, secret, Date.now() / 1000)).toBe(true);
      }
    } finally {
      await context.close();
    }
  });

  it('delivers the win before the bet under the out of order fault', async () => {
    const context = await withReceiver();
    try {
      await setFaultsFor(context.test.application, 'studio-a', { outOfOrder: true });
      const session = await launchSession(context.test.application, variant);
      await driveSession(context.test.application, 'studio-a', session.token, 'win');
      await context.test.application.flush();
      const refs = context.receiver.packets.map((packet) => refOf(packet.body));
      expect(refs[0]?.endsWith(':win')).toBe(true);
      expect(refs[1]?.endsWith(':bet')).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('times out against a receiver slower than the callback timeout', async () => {
    const receiver = await startReceiver({ delayMs: 400 });
    const test = createTestApp(receiver, {
      MOCK_CALLBACK_TIMEOUT_MS: '100',
      MOCK_CALLBACK_MAX_ATTEMPTS: '1',
    });
    try {
      const session = await launchSession(test.application, variant);
      await driveSession(test.application, 'studio-a', session.token, 'bet');
      await test.application.flush();
      expect(receiver.packets).toHaveLength(1);
      const callbacks = await callbacksOf(test);
      expect(callbacks[0]?.['attempts']).toBe(1);
      expect(callbacks[0]?.['outcome']).toBe('failed');
      expect(callbacks[0]?.['lastError']).toBe('timeout');
    } finally {
      await receiver.close();
    }
  });

  it('classifies a refused connection as a network failure', async () => {
    const receiver = await startReceiver();
    const baseUrl = receiver.baseUrl;
    await receiver.close();
    const config = loadConfig({
      MOCK_ADMIN_TOKEN: 'test-admin-token',
      MOCK_OPERATOR_CALLBACK_URL: baseUrl,
      MOCK_CALLBACK_MAX_ATTEMPTS: '1',
      MOCK_SEED: 'test-seed',
    });
    const application = createMockProvidersApp(config, { logger: silentLogger });
    const session = await launchSession(application, variant);
    await driveSession(application, 'studio-a', session.token, 'bet');
    await application.flush();
    const callbacks = await jsonOf(
      await fetchApp(application.app, 'GET', '/admin/callbacks', { headers: adminHeaders() }),
    );
    const records = callbacks['callbacks'] as Record<string, unknown>[];
    expect(records[0]?.['outcome']).toBe('failed');
    expect(records[0]?.['lastError']).toBe('network_error:ECONNREFUSED');
  });

  it('logs event, operation, attempts and outcome without the secret', async () => {
    const receiver = await startReceiver();
    const lines: string[] = [];
    try {
      const config = loadConfig({
        MOCK_ADMIN_TOKEN: 'test-admin-token',
        MOCK_OPERATOR_CALLBACK_URL: receiver.baseUrl,
        MOCK_CALLBACK_MAX_ATTEMPTS: '1',
        MOCK_SEED: 'test-seed',
      });
      const application = createMockProvidersApp(config, {
        logger: createLogger((line) => {
          lines.push(line);
        }),
      });
      const session = await launchSession(application, variant);
      await driveSession(application, 'studio-a', session.token, 'bet');
      await application.flush();
      const secret = config.providerSecrets['studio-a'];
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.join('\n')).not.toContain(secret);
      expect(lines.join('\n')).toContain('callback_delivery');
    } finally {
      await receiver.close();
    }
  });
});
