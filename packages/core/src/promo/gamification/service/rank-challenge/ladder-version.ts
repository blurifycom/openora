import { createHash } from 'node:crypto';

export const ladderVersion = (rows: readonly object[]) =>
  createHash('sha256').update(JSON.stringify(rows)).digest('hex');
