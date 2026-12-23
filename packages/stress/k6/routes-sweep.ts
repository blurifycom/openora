import { check } from 'k6';
import { admin, get, ownPlayer } from './api.ts';
import { ADMIN_ROUTES, PLAYER_ROUTES } from './routes.ts';
import { TREND_STATS, perRoute, writeSummary } from './summary.ts';

const SECONDS_PER_ROUTE = 2;
const paths: Record<string, string> = { ...PLAYER_ROUTES, ...ADMIN_ROUTES };
const isAdminRoute = (route: string) => Object.hasOwn(ADMIN_ROUTES, route);

export const options = {
  summaryTrendStats: TREND_STATS,
  thresholds: perRoute(Object.keys(paths)),
  scenarios: Object.fromEntries(
    Object.keys(paths).map((route, index) => [
      route,
      {
        executor: 'constant-vus',
        vus: 10,
        duration: `${SECONDS_PER_ROUTE}s`,
        startTime: `${index * SECONDS_PER_ROUTE}s`,
        gracefulStop: '1s',
        env: { ROUTE: route },
        exec: 'read',
      },
    ]),
  ),
};

export function read(): void {
  const route = __ENV['ROUTE'] ?? '';
  const session = isAdminRoute(route) ? admin : ownPlayer();
  check(get(route, paths[route] ?? '', session), {
    [`${route} 200`]: ({ status }) => status === 200,
  });
}

export const handleSummary = writeSummary;
