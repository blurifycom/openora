import { describe, expect, it } from 'vitest';
import { MailTemplateSchema } from '../schemas/mail.js';

describe('MailTemplateSchema adminInvitation', () => {
  it('accepts a job queued without the invited email', () => {
    const parsed = MailTemplateSchema.safeParse({
      key: 'adminInvitation',
      data: { token: 'invitation-token', expiresAt: '2026-12-15T10:00:00.000Z' },
    });

    expect(parsed.success).toBe(true);
  });
});
