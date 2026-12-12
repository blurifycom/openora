import type { Context, Hono } from 'hono';
import { problem } from '../http/errors.js';
import { formatAmount } from '../money.js';
import { faultsFor, type MockRound } from '../state.js';
import {
  authenticateOperator,
  matchesProviderScope,
  PROVIDER_VARIANTS,
  readPageWindow,
  toResponsePage,
  wrapPayload,
  type ProviderVariant,
} from '../variants.js';
import {
  applyLatency,
  nowSeconds,
  operatorView,
  providerSecret,
  requestId,
  type RouteDeps,
} from './support.js';

type ReportTotals = {
  readonly currency: string;
  readonly rounds: number;
  readonly bet: string;
  readonly win: string;
  readonly ggr: string;
};

const roundsOf = (deps: RouteDeps, variant: ProviderVariant): readonly MockRound[] =>
  [...deps.state.rounds.values()]
    .filter((round) => round.providerId === variant.id)
    .sort((left, right) =>
      left.createdAt === right.createdAt
        ? left.externalRoundId.localeCompare(right.externalRoundId)
        : left.createdAt.localeCompare(right.createdAt),
    );

const winMinorOf = (round: MockRound): bigint => round.winMinor ?? 0n;

const totalsOf = (rounds: readonly MockRound[]): readonly ReportTotals[] => {
  const grouped = new Map<MockRound['currency'], { bet: bigint; win: bigint; rounds: number }>();
  for (const round of rounds) {
    const current = grouped.get(round.currency) ?? { bet: 0n, win: 0n, rounds: 0 };
    grouped.set(round.currency, {
      bet: current.bet + round.betMinor,
      win: current.win + winMinorOf(round),
      rounds: current.rounds + 1,
    });
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, totals]) => ({
      currency,
      rounds: totals.rounds,
      bet: formatAmount(currency, totals.bet),
      win: formatAmount(currency, totals.win),
      ggr: formatAmount(currency, totals.bet - totals.win),
    }));
};

type ReportRow = {
  readonly externalRoundId: string;
  readonly userId: string;
  readonly gameId: string;
  readonly currency: string;
  readonly bet: string;
  readonly win: string;
  readonly ggr: string;
  readonly multiplier: string | null;
  readonly status: string;
  readonly createdAt: string;
};

const toRow = (round: MockRound): ReportRow => ({
  externalRoundId: round.externalRoundId,
  userId: round.userId,
  gameId: round.gameId,
  currency: round.currency,
  bet: round.betAmount,
  win: round.winAmount ?? formatAmount(round.currency, 0n),
  ggr: formatAmount(round.currency, round.betMinor - winMinorOf(round)),
  multiplier: round.multiplier,
  status: round.status,
  createdAt: round.createdAt,
});

const CSV_HEADER = [
  'external_round_id',
  'user_id',
  'game_id',
  'currency',
  'bet',
  'win',
  'ggr',
  'multiplier',
  'status',
  'created_at',
] as const;

const csvCell = (value: string): string =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

const toCsv = (rows: readonly ReportRow[], totals: readonly ReportTotals[]): string => {
  const lines = [CSV_HEADER.join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.externalRoundId,
        row.userId,
        row.gameId,
        row.currency,
        row.bet,
        row.win,
        row.ggr,
        row.multiplier ?? '',
        row.status,
        row.createdAt,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  for (const total of totals) {
    lines.push(
      ['total', '', '', total.currency, total.bet, total.win, total.ggr, '', 'total', '']
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
};

const handleReport = async (
  deps: RouteDeps,
  variant: ProviderVariant,
  context: Context,
): Promise<Response> => {
  const view = operatorView(context);
  if (
    authenticateOperator(variant, view, providerSecret(deps, variant), nowSeconds()) === 'denied'
  ) {
    return problem(context, 'operatorUnauthorized');
  }
  if (!matchesProviderScope(variant, { params: context.req.param(), query: view.query })) {
    return problem(context, 'providerMismatch');
  }
  const faults = faultsFor(deps.state, variant.id);
  await applyLatency(variant, faults);
  if (faults.failReport) {
    return problem(context, 'reportFailed');
  }
  const rounds = roundsOf(deps, variant);
  const totals = totalsOf(rounds);
  const window = readPageWindow(variant, view.query);
  const rows = rounds
    .slice(window.offset, window.offset + window.limit)
    .map((round) => toRow(round));
  const page = toResponsePage(variant, window, rounds.length);
  if (variant.reportFormat === 'csv') {
    return context.text(toCsv(rows, totals), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'x-report-provider': variant.id,
    });
  }
  return context.json(
    wrapPayload(variant, {
      payload: {
        provider: variant.id,
        generatedAt: new Date().toISOString(),
        total: rounds.length,
        totals,
        rows,
      },
      secret: providerSecret(deps, variant),
      token: null,
      page,
      requestId: requestId(),
    }),
  );
};

export const registerReportRoutes = (app: Hono, deps: RouteDeps): void => {
  for (const variant of PROVIDER_VARIANTS) {
    app.get(variant.paths.report, (context) => handleReport(deps, variant, context));
  }
};
