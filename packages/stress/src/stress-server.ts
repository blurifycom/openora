import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { openSync } from 'node:fs';
import { resolve } from 'node:path';
import { BASE_URL, OUTPUT_DIR } from './config.ts';
import { serverEnv } from './server-env.ts';
import type { ServerStats } from './server.ts';
import { waitUntil } from './wait-until.ts';

const ENTRY = resolve(import.meta.dirname, 'server.ts');
const LOG_FILE = resolve(OUTPUT_DIR, 'server.log');
const CPU_PROFILE = ['--cpu-prof', `--cpu-prof-dir=${resolve(OUTPUT_DIR, 'cpu')}`];

type ServerMessage = { kind: 'ready' } | { kind: 'stats'; stats: ServerStats };

async function nextMessage(child: ChildProcess): Promise<ServerMessage> {
  const crashed = once(child, 'exit').then(([code]) => {
    throw new Error(`the stress server exited with code ${code}, see ${LOG_FILE}`);
  });
  const [message] = await Promise.race([once(child, 'message'), crashed]);
  return message;
}

export async function startServer(databaseUrl: string) {
  const child = spawn(
    process.execPath,
    [...(process.env['STRESS_CPU_PROFILE'] ? CPU_PROFILE : []), ENTRY],
    { env: serverEnv(databaseUrl), stdio: ['ignore', 'ignore', openSync(LOG_FILE, 'w'), 'ipc'] },
  );
  await nextMessage(child);
  await waitUntil('the server is ready', async () => (await fetch(`${BASE_URL}/readyz`)).ok);
  return {
    measure: () => child.send('measure'),
    stats: async (): Promise<ServerStats> => {
      child.send('stats');
      const message = await nextMessage(child);
      if (message.kind !== 'stats') {
        throw new Error('the stress server did not answer with stats');
      }
      return message.stats;
    },
    stop: async () => {
      child.send('stop');
      await once(child, 'exit');
    },
  };
}
