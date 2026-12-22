import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { queue } from '@openora/core/contracts';
import { createBullMqJobQueue } from '../bullmq-job-queue.js';

const SERVER_INFO = 'redis_version:7.2.0\r\nloading:0\r\n';
const CLOSE_LIMIT_MS = 5_000;
const UNANSWERED_QUEUE = queue('close-before-ready');

let server: Server;
let url: string;
let sockets: Set<Socket>;
let stalledInfos: number;

function answerOnlyTheReadyCheck(socket: Socket) {
  let infos = 0;
  sockets.add(socket);
  socket.on('error', () => undefined);
  socket.on('close', () => sockets.delete(socket));
  socket.on('data', (chunk) => {
    for (const [, command] of chunk.toString().matchAll(/\*\d+\r\n\$\d+\r\n(\w+)\r\n/g)) {
      if (command?.toLowerCase() !== 'info') {
        socket.write('+OK\r\n');
        continue;
      }
      infos += 1;
      if (infos === 1) {
        socket.write(`$${SERVER_INFO.length}\r\n${SERVER_INFO}\r\n`);
      } else {
        stalledInfos += 1;
      }
    }
  });
}

beforeEach(async () => {
  sockets = new Set();
  stalledInfos = 0;
  server = createServer(answerOnlyTheReadyCheck);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('the stub redis has no port');
  }
  url = `redis://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  for (const socket of sockets) {
    socket.destroy();
  }
  await new Promise((resolve) => server.close(resolve));
});

describe('BullMqJobQueue close', () => {
  it('leaves no unhandled rejection when a connection is still initialising', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const jobs = createBullMqJobQueue(url);
      jobs.registerWorker({
        queue: UNANSWERED_QUEUE,
        schema: z.object({}),
        handler: async () => undefined,
      });
      const write = jobs.enqueue(UNANSWERED_QUEUE, {}).catch((err: unknown) => err);
      await expect.poll(() => stalledInfos).toBe(3);

      await jobs.close();

      expect(await write).toMatchObject({ message: 'Connection is closed.' });
      await expect.poll(() => sockets.size).toBe(0);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it(
    'stops within its limit when redis is unreachable',
    async () => {
      await new Promise((resolve) => server.close(resolve));
      const jobs = createBullMqJobQueue(url);
      void jobs.enqueue(UNANSWERED_QUEUE, {}).catch(() => undefined);

      await expect(jobs.close()).resolves.toBeUndefined();
    },
    CLOSE_LIMIT_MS,
  );
});
