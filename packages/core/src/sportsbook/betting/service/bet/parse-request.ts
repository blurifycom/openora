import * as z from 'zod';
import { SportsbookConfirmArgsSchema } from '@openora/core/contracts';
import { LedgerRefusal } from './bet.errors.js';
import { invalidAmount } from './invalid-amount.js';

const AMOUNT_FIELDS: ReadonlySet<PropertyKey> = new Set([
  'stake',
  'potentialPayout',
  'payout',
  'promotionAmount',
  'promotionPotential',
  'legs.odds',
  'promotion.potentialAmount',
]);

const issueField = ({ path }: z.core.$ZodIssue): PropertyKey | undefined => {
  if (path[0] === 'legs' && path[2] === 'odds') {
    return 'legs.odds';
  }
  return path[0] === 'promotion' && path[1] === 'potentialAmount'
    ? 'promotion.potentialAmount'
    : path[0];
};

const RequestTxKeySchema = SportsbookConfirmArgsSchema.pick({
  provider: true,
  providerTxId: true,
  providerBetId: true,
});

export function parseRequest<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return parsed.data;
  }
  const fields = [...new Set(parsed.error.issues.map(issueField))];
  const refusable = (field: PropertyKey | undefined) =>
    AMOUNT_FIELDS.has(field ?? '') || field === 'sessionId' || field === 'promotion';
  if (!fields.every(refusable)) {
    throw parsed.error;
  }
  if (fields.includes('promotion')) {
    throw new LedgerRefusal('promotion_not_allowed');
  }
  if (fields.includes('sessionId')) {
    throw new LedgerRefusal('session_invalid');
  }
  const key = RequestTxKeySchema.parse(input);
  throw invalidAmount(key, { ...key, fields: fields.map(String) });
}
