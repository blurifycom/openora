import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { OUTPUT_DIR, PLAYERS_FILE } from './config.ts';

export type SignedIn = { cookie: string; ip: string };

export type StressPlayers = {
  template: string;
  players: SignedIn[];
  admin: SignedIn;
  gameIds: string[];
  categorySlug: string;
};

export function writePlayers(content: StressPlayers): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(PLAYERS_FILE, JSON.stringify(content), { mode: 0o600 });
}

export const readPlayers = (): StressPlayers => JSON.parse(readFileSync(PLAYERS_FILE, 'utf8'));
