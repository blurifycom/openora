import type { DrizzleDb } from '@openora/core/server';
import { and, eq } from 'drizzle-orm';
import { hashPassword } from 'better-auth/crypto';
import { CREDENTIAL_PROVIDER_ID, account, user } from '@openora/core/pam/schema/identity';
import { assignRoleByKey } from '@openora/core/iam/seed';

export type SeedAuth = {
  api: {
    signUpEmail(args: {
      body: { email: string; password: string; name: string; username: string };
    }): Promise<unknown>;
  };
};

type EnsureUserInput = {
  email: string;
  password: string;
  name: string;
  role: string;
  isActive: boolean;
  createdAt?: Date;
  phoneNumber?: string | null;
  phoneVerified?: boolean;
  phoneVerifiedAt?: Date | null;
};

function usernameFor(email: string): string {
  const base =
    email
      .split('@')[0]
      ?.toLowerCase()
      .replaceAll(/[^a-z0-9_]+/g, '_') ?? 'seed';
  return base.length < 3 ? `seed_${base}` : base.slice(0, 20);
}

export async function ensureUser(
  db: DrizzleDb,
  auth: SeedAuth,
  input: EnsureUserInput,
): Promise<{ id: string; role: string } | null> {
  let [existing] = await db
    .select({ id: user.id, role: user.role })
    .from(user)
    .where(eq(user.email, input.email));
  const created = !existing;
  if (created) {
    await auth.api.signUpEmail({
      body: {
        email: input.email,
        password: input.password,
        name: input.name,
        username: usernameFor(input.email),
      },
    });
    [existing] = await db
      .select({ id: user.id, role: user.role })
      .from(user)
      .where(eq(user.email, input.email));
  }
  if (!existing) {
    return null;
  }
  if (!created) {
    await db
      .update(account)
      .set({ password: await hashPassword(input.password) })
      .where(and(eq(account.userId, existing.id), eq(account.providerId, CREDENTIAL_PROVIDER_ID)));
  }
  const role = existing.role === 'admin' || input.role === 'admin' ? 'admin' : input.role;
  const patch: Partial<typeof user.$inferInsert> = {
    name: input.name,
    role,
    isActive: input.isActive,
    emailVerified: true,
  };
  if (input.createdAt) {
    patch.createdAt = input.createdAt;
  }
  if (input.phoneNumber !== undefined) {
    patch.phoneNumber = input.phoneNumber;
  }
  if (input.phoneVerified !== undefined) {
    patch.phoneVerified = input.phoneVerified;
  }
  if (input.phoneVerifiedAt !== undefined) {
    patch.phoneVerifiedAt = input.phoneVerifiedAt;
  }
  await db.update(user).set(patch).where(eq(user.id, existing.id));
  return { id: existing.id, role };
}

type DemoStaffInput = {
  db: DrizzleDb;
  auth: SeedAuth;
  admin: { email: string; password: string; name: string };
  log: (msg: string) => void;
};

export async function seedDemoStaff({ db, auth, admin, log }: DemoStaffInput) {
  const adminUser = await ensureUser(db, auth, {
    email: admin.email,
    password: admin.password,
    name: admin.name,
    role: 'admin',
    isActive: true,
  });
  if (adminUser) {
    await assignRoleByKey(db, adminUser.id, 'super-admin');
    log(`Admin ready: ${admin.email} / ${admin.password}`);
  }

  const moderator = {
    email: 'moderator@oss.dev',
    password: 'password1234',
    name: 'Chat Moderator',
  };
  const moderatorUser = await ensureUser(db, auth, {
    ...moderator,
    role: 'admin',
    isActive: true,
  });
  if (moderatorUser) {
    await assignRoleByKey(db, moderatorUser.id, 'admin');
    log(`Chat moderator ready: ${moderator.email} / ${moderator.password}`);
  }

  let userCount = adminUser ? 1 : 0;
  if (moderatorUser && moderatorUser.id !== adminUser?.id) {
    userCount += 1;
  }
  return { adminUser, userCount };
}
