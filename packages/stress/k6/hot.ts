import { scenario } from 'k6/execution';
import { pick, players } from './api.ts';
import { playRound } from './play-round.ts';
import { TREND_STATS, perRoute, writeSummary } from './summary.ts';

export const options = {
  summaryTrendStats: TREND_STATS,
  thresholds: perRoute(['round-start', 'round-end']),
  scenarios: {
    hot: { executor: 'constant-vus', vus: 20, duration: __ENV['DURATION'] ?? '10s', exec: 'bet' },
  },
};

export const bet = () => playRound(pick(players, 0), scenario.iterationInTest);

export const handleSummary = writeSummary;
