export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export const isoDay = (date: Date): string => date.toISOString().slice(0, 10);
