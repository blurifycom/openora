export const SPORTSBOOK_RG_EVAL_TOPICS = [
  'sportsbook.bet.placed',
  'sportsbook.bet.cancelled',
  'sportsbook.bet.settled',
  'sportsbook.bet.reopened',
  'sportsbook.debt.changed',
] as const;

export const RG_EVAL_TRIGGERS = [
  'wallet.deposit.completed',
  'gaming.round.ended',
  'rg.exclusion.login_blocked',
  'rg.limit.set',
  ...SPORTSBOOK_RG_EVAL_TOPICS,
] as const;

export type RgEvalTrigger = (typeof RG_EVAL_TRIGGERS)[number];
