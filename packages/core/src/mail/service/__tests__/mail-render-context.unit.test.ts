import { describe, expect, it, vi } from 'vitest';
import type {
  EmailRenderContext,
  JobQueueAdapter,
  MailTemplate,
  PlayEligibilityPort,
  PlayRefusal,
} from '@openora/core/contracts';
import type { MailSendJob } from '../../contract/index.js';
import { MailService } from '../mail.service.js';

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));

vi.mock('@openora/core/server', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

const USER_ID = '00000000-0000-4000-8000-000000000001';
const RESET: MailTemplate = {
  key: 'resetPasswordOtp',
  data: { otp: '123456', email: 'player@example.test' },
};

function setup(playEligibility: PlayEligibilityPort | null, hasEmail = true) {
  const send = vi.fn(async () => {});
  const contexts: EmailRenderContext[] = [];
  const service = new MailService({
    sender: { send },
    renderer: {
      render: (_template, _locale, _name, _code, context) => {
        contexts.push(context);
        return { subject: 's', html: 'h', text: 't' };
      },
    },
    directory: {
      getMailRecipient: async () =>
        hasEmail ? { email: 'p@e.test', language: 'en', name: null, antiPhishingCode: null } : null,
    },
    jobQueue: {} as JobQueueAdapter,
    audit: null,
    encryptionSecret: 'a-test-secret-that-is-at-least-32-chars',
    playEligibility,
  });
  const deliver = (recipient: MailSendJob['recipient'] = { kind: 'user', userId: USER_ID }) =>
    service.deliver({ recipient, template: RESET });
  return { send, contexts, deliver };
}

const answering = (refusal: PlayRefusal | null) => {
  const checkPlay = vi.fn(async () => refusal);
  return { checkPlay, port: { isRestricted: async () => refusal !== null, checkPlay } };
};

describe('MailService render context', () => {
  it('renders an eligible player mail as not play-restricted', async () => {
    const { send, contexts, deliver } = setup(answering(null).port);
    await deliver();
    expect(contexts).toEqual([{ playRestricted: false }]);
    expect(send).toHaveBeenCalledOnce();
  });

  it('renders a player mail as play-restricted when play eligibility is not wired', async () => {
    const { send, contexts, deliver } = setup(null);
    await deliver();
    expect(contexts).toEqual([{ playRestricted: true }]);
    expect(send).toHaveBeenCalledOnce();
  });

  it('fails closed and still sends when the eligibility check throws', async () => {
    logError.mockClear();
    const { send, contexts, deliver } = setup({
      isRestricted: async () => false,
      checkPlay: async () => {
        throw new Error('db down');
      },
    });
    await deliver();
    expect(contexts).toEqual([{ playRestricted: true }]);
    expect(send).toHaveBeenCalledOnce();
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, key: 'resetPasswordOtp' }),
      'mail play eligibility check failed',
    );
  });

  it.each([
    'self_excluded',
    'cooling_off',
    'account_suspended',
    'account_closed',
    'account_inactive',
  ] as const)('renders a %s player mail as play-restricted', async (refusal) => {
    const { send, contexts, deliver } = setup(answering(refusal).port);
    await deliver();
    expect(contexts).toEqual([{ playRestricted: true }]);
    expect(send).toHaveBeenCalledOnce();
  });

  it('renders an address mail as not play-restricted without asking play eligibility', async () => {
    const { checkPlay, port } = answering('self_excluded');
    const { send, contexts, deliver } = setup(port);
    await deliver({ kind: 'address', email: 'someone@example.test' });
    expect(contexts).toEqual([{ playRestricted: false }]);
    expect(checkPlay).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it('neither asks play eligibility nor renders when the player has no email', async () => {
    const { checkPlay, port } = answering(null);
    const { send, contexts, deliver } = setup(port, false);
    await deliver();
    expect(checkPlay).not.toHaveBeenCalled();
    expect(contexts).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
