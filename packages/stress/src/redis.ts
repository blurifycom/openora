import { execFileSync, spawnSync } from 'node:child_process';
import { CONTAINER_LABEL, REDIS_IMAGE, REDIS_PORT } from './config.ts';
import { waitUntil } from './wait-until.ts';

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

const answers = (container: string): boolean =>
  spawnSync('docker', ['exec', container, 'valkey-cli', 'ping'], {
    encoding: 'utf8',
  }).stdout.trim() === 'PONG';

export async function startThrowawayRedis(): Promise<() => void> {
  const container = docker(
    'run',
    '-d',
    '--rm',
    '--label',
    CONTAINER_LABEL,
    '-p',
    `127.0.0.1:${REDIS_PORT}:6379`,
    REDIS_IMAGE,
    'valkey-server',
    '--appendonly',
    'yes',
    '--maxmemory-policy',
    'noeviction',
  );
  await waitUntil('the throwaway redis is ready', () => answers(container));
  return () => {
    docker('stop', container);
  };
}
