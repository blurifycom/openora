import { describe, expect, it, vi } from 'vitest';
import type {
  JobQueueAdapter,
  MailTemplate,
  PlayEligibilityPort,
  PlayRefusal,
} from '@openora/core/contracts';
import { createMailService } from '../mail.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';

function setup(playEligibility: PlayEligibilityPort | null) {
  const send = vi.fn(async () => {});
  const service = createMailService({
    sender: { send },
    renderer: { render: () => ({ subject: 's', html: 'h', text: 't' }) },
    directory: {
      getMailRecipient: async () => ({
        email: 'player@example.test',
        language: 'en',
        name: null,
        antiPhishingCode: null,
      }),
    },
    jobQueue: {} as JobQueueAdapter,
    audit: null,
    encryptionSecret: 'a-test-secret-that-is-at-least-32-chars',
    playEligibility,
  });
  const deliver = (template: MailTemplate) =>
    service.deliver({ recipient: { kind: 'user', userId: USER_ID }, template });
  return { send, deliver };
}

const refusing = (refusal: PlayRefusal | null): PlayEligibilityPort => ({
  isRestricted: async () => refusal !== null,
  checkPlay: async () => refusal,
});

const PLAY_AGAIN: [string, MailTemplate][] = [
  ['admin cooling-off lift', { key: 'rgCoolingOffLifted', data: { initiatedBy: 'admin' } }],
  ['cooling-off expiry', { key: 'rgCoolingOffLifted', data: { initiatedBy: 'system' } }],
  ['admin self-exclusion lift', { key: 'rgSelfExclusionLifted', data: { initiatedBy: 'admin' } }],
];

describe('MailService play-again mails', () => {
  it.each(
    PLAY_AGAIN.flatMap(([label, template]) =>
      (
        [
          'self_excluded',
          'cooling_off',
          'account_suspended',
          'account_closed',
          'account_inactive',
        ] as const
      ).map((refusal) => [label, refusal, template] as const),
    ),
  )('skips the %s mail while the player is still %s', async (_label, refusal, template) => {
    const { send, deliver } = setup(refusing(refusal));
    await deliver(template);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(PLAY_AGAIN)('sends the %s mail once no restriction is left', async (_label, template) => {
    const { send, deliver } = setup(refusing(null));
    await deliver(template);
    expect(send).toHaveBeenCalledOnce();
  });

  it('skips a play-again mail when play eligibility is not wired', async () => {
    const { send, deliver } = setup(null);
    await deliver({ key: 'rgCoolingOffLifted', data: { initiatedBy: 'admin' } });
    expect(send).not.toHaveBeenCalled();
  });

  it('retries instead of sending when the eligibility check fails', async () => {
    const { send, deliver } = setup({
      isRestricted: async () => false,
      checkPlay: async () => {
        throw new Error('db down');
      },
    });
    await expect(
      deliver({ key: 'rgSelfExclusionLifted', data: { initiatedBy: 'admin' } }),
    ).rejects.toThrow('db down');
    expect(send).not.toHaveBeenCalled();
  });

  it('still sends other RG mails to a restricted player', async () => {
    const { send, deliver } = setup(refusing('self_excluded'));
    await deliver({
      key: 'rgCoolingOffActivated',
      data: { expiresAt: new Date().toISOString(), initiatedBy: 'admin' },
    });
    expect(send).toHaveBeenCalledOnce();
  });
});
