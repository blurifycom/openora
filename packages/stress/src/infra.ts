import { execFileSync } from 'node:child_process';
import { CONTAINER_LABEL, POSTGRES_CONTAINER, POSTGRES_PORT } from './config.ts';

const POSTGRES_SETTINGS = [
  'shared_preload_libraries=pg_stat_statements',
  'track_io_timing=on',
  'shared_buffers=1GB',
  'max_connections=200',
  'log_lock_waits=on',
].flatMap((setting) => ['-c', setting]);

execFileSync(
  'docker',
  [
    'run',
    '-d',
    '--name',
    POSTGRES_CONTAINER,
    '--label',
    CONTAINER_LABEL,
    '--shm-size',
    '1g',
    '-e',
    'POSTGRES_PASSWORD=postgres',
    '-p',
    `127.0.0.1:${POSTGRES_PORT}:5432`,
    'postgres:18.7-alpine',
    'postgres',
    ...POSTGRES_SETTINGS,
  ],
  { stdio: 'inherit' },
);
