import { ORPCError } from '@orpc/server';
import { hashPassword } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { UserCommands, User } from '@openora/core/contracts';
import {
  type DrizzleService,
  type DrizzleTx,
  isUniqueConstraintViolation,
  findOneOrThrow,
} from '@openora/core/server';
import { isSameUsername, assertUsernameAllowed } from '../../../shared/username.js';
import { user, account, CREDENTIAL_PROVIDER_ID } from '../../schema/index.js';
import type { PlayEligibilityPublisher } from '../eligibility/play-eligibility-publisher.js';

export const generatedAdminUsername = () => `admin_${randomBytes(6).toString('hex')}`;

type DrizzleUserCommandsDeps = {
  drizzle: DrizzleService;
  playEligibility: PlayEligibilityPublisher;
  reservedUsernames?: readonly string[];
};

function publishPlayEligibility(deps: DrizzleUserCommandsDeps, userId: User['id'], tx: unknown) {
  return deps.playEligibility.publish(tx as DrizzleTx, userId);
}

async function setUsername(
  deps: DrizzleUserCommandsDeps,
  userId: User['id'],
  username: string,
  tx?: unknown,
): Promise<{ success: boolean }> {
  if (tx === undefined) {
    return deps.drizzle.db.transaction((trx) => setUsername(deps, userId, username, trx));
  }
  const db = tx as DrizzleTx;
  const [current] = await db
    .select({ username: user.username })
    .from(user)
    .where(eq(user.id, userId))
    .for('no key update');
  if (!current || !isSameUsername(current.username, username)) {
    assertUsernameAllowed(username, deps.reservedUsernames);
  }
  try {
    await db.update(user).set({ username, name: username }).where(eq(user.id, userId));
  } catch (error) {
    if (isUniqueConstraintViolation(error, 'user_username_unique')) {
      throw new ORPCError('CONFLICT', { message: 'Username is already in use' });
    }
    throw error;
  }
  return { success: true };
}

async function createAdmin(
  deps: DrizzleUserCommandsDeps,
  input: { email: string; name: string; password: string },
  tx?: unknown,
) {
  const db = tx === undefined ? deps.drizzle.db : (tx as DrizzleTx);
  const passwordHash = await hashPassword(input.password);
  try {
    const created = findOneOrThrow(
      await db
        .insert(user)
        .values({
          email: input.email.toLowerCase(),
          name: input.name,
          username: generatedAdminUsername(),
          role: 'admin',
          emailVerified: true,
          passwordMeetsPolicy: true,
        })
        .returning({ id: user.id }),
      new Error('admin user insert returned no row'),
    );
    await db.insert(account).values({
      userId: created.id,
      accountId: created.id,
      providerId: CREDENTIAL_PROVIDER_ID,
      password: passwordHash,
    });
    return created;
  } catch (error) {
    if (isUniqueConstraintViolation(error, 'user_email_unique')) {
      throw new ORPCError('CONFLICT', {
        message: 'Email is already in use',
        data: { reason: 'email_taken' },
      });
    }
    throw error;
  }
}

export function createDrizzleUserCommands(deps: DrizzleUserCommandsDeps) {
  return {
    publishPlayEligibility: (userId: User['id'], tx: unknown) =>
      publishPlayEligibility(deps, userId, tx),
    setUsername: (userId: User['id'], username: string, tx?: unknown) =>
      setUsername(deps, userId, username, tx),
    createAdmin: (input: { email: string; name: string; password: string }, tx?: unknown) =>
      createAdmin(deps, input, tx),
  } satisfies UserCommands;
}

export type DrizzleUserCommands = ReturnType<typeof createDrizzleUserCommands>;
