import { check } from 'k6';
import { gameIds, pick, post } from './api.ts';

export function playRound(session: { cookie: string; ip: string }, turn: number): void {
  const started = post('round-start', '/gaming/rounds/start', session, {
    gameId: pick(gameIds, turn),
    currency: 'USD',
    betAmount: '1',
  });
  if (!check(started, { 'round started': ({ status }) => status === 200 })) {
    return;
  }
  const { roundId } = started.json() as { roundId: string };
  const ended = post('round-end', `/gaming/rounds/${roundId}/end`, session, {});
  check(ended, { 'round ended': ({ status }) => status === 200 });
}
