import { ORPCError } from '@orpc/server';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleService, Auth } from '@openora/core/server';
import { account } from '../../schema/index.js';

export async function accountPasswordMatches({
  drizzle,
  auth,
  userId,
  password,
}: {
  drizzle: DrizzleService;
  auth: Auth;
  userId: User['id'];
  password: string;
}): Promise<boolean> {
  const [credential] = await drizzle.db
    .select({ password: account.password })
    .from(account)
    .where(and(eq(account.userId, userId), isNotNull(account.password)))
    .limit(1);
  if (!credential?.password) {
    return false;
  }
  const authContext = await auth.$context;
  return authContext.password.verify({ password, hash: credential.password });
}

export async function assertAccountPassword(input: {
  drizzle: DrizzleService;
  auth: Auth;
  userId: User['id'];
  password: string;
}): Promise<void> {
  if (!(await accountPasswordMatches(input))) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Current password is invalid.' });
  }
}
