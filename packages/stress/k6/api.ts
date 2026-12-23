import http from 'k6/http';
import { SharedArray } from 'k6/data';
import { vu } from 'k6/execution';
import type { StressPlayers } from '../src/players-file.ts';

const BASE_URL = __ENV['BASE_URL'];
const [world] = new SharedArray('world', () => [
  JSON.parse(open(__ENV['PLAYERS_FILE'] ?? '')) as StressPlayers,
]);

if (!world) {
  throw new Error('PLAYERS_FILE is empty, run stress:prepare first');
}

export const { admin, categorySlug, gameIds, players } = world;

type Session = { cookie: string; ip: string };

export const ownPlayer = (): Session => pick(players, vu.idInTest);

export function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) {
    throw new Error('nothing to pick from');
  }
  return item;
}

const params = (route: string, session: Session) => ({
  headers: {
    'content-type': 'application/json',
    cookie: session.cookie,
    origin: BASE_URL ?? '',
    'x-real-ip': session.ip,
  },
  tags: { route },
});

export const get = (route: string, path: string, session: Session) =>
  http.get(`${BASE_URL}${path}`, { ...params(route, session), responseType: 'none' });

export const post = (route: string, path: string, session: Session, body: unknown) =>
  http.post(`${BASE_URL}${path}`, JSON.stringify(body), params(route, session));
