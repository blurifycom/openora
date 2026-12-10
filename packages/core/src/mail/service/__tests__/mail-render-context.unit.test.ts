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

const { logError, logWarn } = vi.hoisted(() => ({ logError: vi.fn(), logWarn: vi.fn() }));

vi.mock('@openora/core/server', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ error: logError, warn: logWarn, info: vi.fn(), debug: vi.fn() }),
}));

const USER_ID = '00000000-0000-4000-8000-000000000001';
const RESET: MailTemplate = {
  key: 'resetPasswordOtp',
  data: { otp: '123456', email: 'player@example.test' },
};

function setup(playEligibility: PlayEligibilityPort | null, hasEmail = true) {
  const send = vi.fn(async () => {});
  const contexts: (EmailRenderContext | undefined)[] = [];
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
  it('renders a player mail as play-restricted when play eligibility is not wired', async () => {
    logWarn.mockClear();
    const { send, contexts, deliver } = setup(null);
    await deliver();
    expect(contexts).toEqual([{ playRestricted: true }]);
    expect(send).toHaveBeenCalledOnce();
    expect(logWarn).toHaveBeenCalledWith(
      { userId: USER_ID, key: 'resetPasswordOtp' },
      'mail play eligibility not bound',
    );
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

  it('reads play eligibility again on every delivery attempt', async () => {
    let refusal: PlayRefusal | null = 'cooling_off';
    const { contexts, deliver } = setup({
      isRestricted: async () => refusal !== null,
      checkPlay: async () => refusal,
    });
    await deliver();
    refusal = null;
    await deliver();
    expect(contexts).toEqual([{ playRestricted: true }, { playRestricted: false }]);
  });

  it('neither asks play eligibility nor renders when the player has no email', async () => {
    const { checkPlay, port } = answering(null);
    const { send, contexts, deliver } = setup(port, false);
    await deliver();
    expect(checkPlay).not.toHaveBeenCalled();
    expect(contexts).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('renders an address mail as play-restricted when its owner is self-excluded', async () => {
    const { checkPlay, port } = answering('self_excluded');
    const { contexts, deliver } = setup(port);
    await deliver({ kind: 'address', email: 'p@e.test', ownerUserId: USER_ID });
    expect(contexts).toEqual([{ playRestricted: true }]);
    expect(checkPlay).toHaveBeenCalledWith(USER_ID, undefined);
  });

  it('fails closed for an address mail when the owner eligibility check throws', async () => {
    logError.mockClear();
    const { send, contexts, deliver } = setup({
      isRestricted: async () => false,
      checkPlay: async () => {
        throw new Error('db down');
      },
    });
    await deliver({ kind: 'address', email: 'p@e.test', ownerUserId: USER_ID });
    expect(contexts).toEqual([{ playRestricted: true }]);
    expect(send).toHaveBeenCalledOnce();
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, key: 'resetPasswordOtp' }),
      'mail play eligibility check failed',
    );
  });

  it('renders an address mail with no owner as not restricted without asking eligibility', async () => {
    const { checkPlay, port } = answering('self_excluded');
    const { contexts, deliver } = setup(port);
    await deliver({ kind: 'address', email: 'p@e.test' });
    expect(contexts).toEqual([{ playRestricted: false }]);
    expect(checkPlay).not.toHaveBeenCalled();
  });
});
