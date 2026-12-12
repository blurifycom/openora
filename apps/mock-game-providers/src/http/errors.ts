import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export type ProblemSpec = {
  readonly status: ContentfulStatusCode;
  readonly message: string;
};

export const PROBLEMS = {
  operatorUnauthorized: { status: 401, message: 'operator credential rejected' },
  adminUnauthorized: { status: 401, message: 'admin credential rejected' },
  unknownRoute: { status: 404, message: 'route not found' },
  unknownSession: { status: 404, message: 'session unknown' },
  sessionExpired: { status: 410, message: 'session expired' },
  unknownRound: { status: 404, message: 'round unknown' },
  roundMismatch: { status: 409, message: 'round conflicts with the recorded round' },
  roundClosed: { status: 409, message: 'round already closed' },
  unknownGame: { status: 422, message: 'game is not in the provider catalogue' },
  invalidPayload: { status: 422, message: 'request payload rejected' },
  currencyRejected: { status: 422, message: 'currency is not accepted by this provider' },
  amountPrecision: { status: 422, message: 'amount precision exceeds the currency scale' },
  providerMismatch: { status: 404, message: 'provider scope mismatch' },
  catalogueUnavailable: { status: 503, message: 'catalogue unavailable' },
  launchFailed: { status: 503, message: 'launch failed' },
  settlementFailed: { status: 503, message: 'settlement failed' },
  reportFailed: { status: 503, message: 'report failed' },
  internalError: { status: 500, message: 'internal error' },
} as const satisfies Record<string, ProblemSpec>;

export type ProblemName = keyof typeof PROBLEMS;

export const problem = (context: Context, name: ProblemName): Response =>
  context.json({ error: { code: name, message: PROBLEMS[name].message } }, PROBLEMS[name].status);
