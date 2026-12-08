import { describe, expect, it } from 'vitest';
import { MailTemplateSchema } from '../schemas/mail.js';

const adminInvitation = (data: Record<string, unknown>) =>
  MailTemplateSchema.safeParse({
    key: 'adminInvitation',
    data: { token: 'invitation-token', expiresAt: '2026-12-15T10:00:00.000Z', ...data },
  });

describe('MailTemplateSchema adminInvitation', () => {
  it('accepts a job queued without the invited email', () => {
    expect(adminInvitation({}).success).toBe(true);
  });

  it('refuses an invited email that is not an email', () => {
    expect(adminInvitation({ email: 'not-an-email' }).success).toBe(false);
  });

  it('keeps the invited email in the parsed data', () => {
    expect(adminInvitation({ email: 'staff@test.dev' }).data?.data).toMatchObject({
      email: 'staff@test.dev',
    });
  });
});
