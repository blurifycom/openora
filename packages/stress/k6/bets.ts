import { scenario } from 'k6/execution';
import { ownPlayer } from './api.ts';
import { playRound } from './play-round.ts';
import { TREND_STATS, perRoute, writeSummary } from './summary.ts';

export const options = {
  summaryTrendStats: TREND_STATS,
  thresholds: perRoute(['round-start', 'round-end']),
  scenarios: {
    bets: {
      executor: 'constant-vus',
      vus: Number(__ENV['VUS'] ?? 50),
      duration: __ENV['DURATION'] ?? '30s',
      exec: 'bet',
    },
  },
};

export const bet = () => playRound(ownPlayer(), scenario.iterationInTest);

export const handleSummary = writeSummary;
