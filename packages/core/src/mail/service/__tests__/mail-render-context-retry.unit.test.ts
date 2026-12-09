import { describe, expect, it } from 'vitest';
import type { EmailRenderContext, JobQueueAdapter, PlayRefusal } from '@openora/core/contracts';
import { MailService } from '../mail.service.js';

describe('MailService render context across retries', () => {
  it('reads play eligibility again on every delivery attempt', async () => {
    let refusal: PlayRefusal | null = 'cooling_off';
    const contexts: EmailRenderContext[] = [];
    const service = new MailService({
      sender: { send: async () => {} },
      renderer: {
        render: (_template, _locale, _name, _code, context) => {
          contexts.push(context);
          return { subject: 's', html: 'h', text: 't' };
        },
      },
      directory: {
        getMailRecipient: async () => ({
          email: 'p@e.test',
          language: 'en',
          name: null,
          antiPhishingCode: null,
        }),
      },
      jobQueue: {} as JobQueueAdapter,
      audit: null,
      encryptionSecret: 'a-test-secret-that-is-at-least-32-chars',
      playEligibility: {
        isRestricted: async () => refusal !== null,
        checkPlay: async () => refusal,
      },
    });
    const job = {
      recipient: { kind: 'user' as const, userId: '00000000-0000-4000-8000-000000000001' },
      template: { key: 'resetPasswordOtp' as const, data: { otp: '123456', email: 'p@e.test' } },
    };
    await service.deliver(job, 1);
    refusal = null;
    await service.deliver(job, 2);
    expect(contexts).toEqual([{ playRestricted: true }, { playRestricted: false }]);
  });
});
