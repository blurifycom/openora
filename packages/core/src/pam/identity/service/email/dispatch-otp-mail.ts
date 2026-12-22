import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { MailDispatchPort, User } from '@openora/core/contracts';
import type { DispatchOtpMail } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export async function dispatchOtpMail(
  deps: IdentityDeps,
  mail: MailDispatchPort,
  { to, template, recipientName, antiPhishingCode, ownerUserId }: Parameters<DispatchOtpMail>[0],
) {
  const idempotencyKey = `otp:${template.key}:${randomUUID()}`;
  if (ownerUserId) {
    const [owner] = await deps.drizzle.db
      .select({
        name: user.username,
        antiPhishingCode: user.antiPhishingCode,
        language: user.language,
      })
      .from(user)
      .where(eq(user.id, ownerUserId))
      .limit(1);
    await mail.toAddress({
      email: to,
      template,
      idempotencyKey,
      recipientName: owner?.name ?? null,
      antiPhishingCode: owner?.antiPhishingCode ?? null,
      ownerUserId,
      ...(owner?.language ? { locale: owner.language } : {}),
    });
    return;
  }
  const recipient = await findUserByEmail(deps, to);
  if (recipient) {
    await mail.toUser({ userId: recipient.id, template, idempotencyKey });
    return;
  }
  await mail.toAddress({
    email: to,
    template,
    idempotencyKey,
    ...(recipientName !== undefined ? { recipientName } : {}),
    ...(antiPhishingCode !== undefined ? { antiPhishingCode } : {}),
  });
}

async function findUserByEmail(
  deps: IdentityDeps,
  email: string,
): Promise<{ id: User['id'] } | undefined> {
  const [row] = await deps.drizzle.db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email.toLowerCase()))
    .limit(1);
  return row;
}
