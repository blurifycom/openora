type Summary = { metrics: Record<string, { values: Record<string, number> }> };

export const TREND_STATS = ['avg', 'p(50)', 'p(95)', 'p(99)', 'max', 'count'];

export const perRoute = (routes: readonly string[]) =>
  Object.fromEntries(
    routes.flatMap((route) => [
      [`http_req_duration{route:${route}}`, ['max>=0']],
      [`http_req_failed{route:${route}}`, ['rate<=1']],
    ]),
  );

export const writeSummary = (data: Summary) => ({
  [__ENV['SUMMARY_FILE'] ?? 'summary.json']: JSON.stringify(data.metrics),
});
