import { sql } from 'drizzle-orm';
import { walletTransaction } from '../../schema/index.js';

export const depositedAt = () =>
  sql<Date>`coalesce(${walletTransaction.reviewedAt}, ${walletTransaction.createdAt})`;
