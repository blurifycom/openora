export const LIMIT_ORDERING_PERIODS = ['daily', 'weekly', 'monthly'] as const;

export type OrderingPeriod = (typeof LIMIT_ORDERING_PERIODS)[number];
