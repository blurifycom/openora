import { check } from 'k6';
import { scenario } from 'k6/execution';
import { get, ownPlayer, pick } from './api.ts';
import { playRound } from './play-round.ts';
import { PLAYER_ROUTES } from './routes.ts';
import { TREND_STATS, perRoute, writeSummary } from './summary.ts';

const READS = Object.entries(PLAYER_ROUTES);
const arrivals = (rate: number, exec: string) => ({
  executor: 'constant-arrival-rate',
  rate,
  timeUnit: '1s',
  duration: __ENV['DURATION'] ?? '30s',
  preAllocatedVUs: 50,
  maxVUs: 200,
  exec,
});

export const options = {
  summaryTrendStats: TREND_STATS,
  thresholds: perRoute(['round-start', 'round-end', ...Object.keys(PLAYER_ROUTES)]),
  scenarios: {
    bets: arrivals(Number(__ENV['BET_RATE'] ?? 20), 'bet'),
    reads: arrivals(Number(__ENV['READ_RATE'] ?? 60), 'read'),
  },
};

export const bet = () => playRound(ownPlayer(), scenario.iterationInTest);

export function read(): void {
  const [route, path] = pick(READS, scenario.iterationInTest);
  check(get(route, path, ownPlayer()), { 'read answered': ({ status }) => status === 200 });
}

export const handleSummary = writeSummary;
