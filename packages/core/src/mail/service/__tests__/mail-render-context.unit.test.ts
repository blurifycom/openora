import { describe, expect, it, vi } from 'vitest';
import type {
  EmailRenderContext,
  JobQueueAdapter,
  MailTemplate,
  PlayEligibilityPort,
  PlayRefusal,
} from '@openora/core/contracts';
import type { MailSendJob } from '../../contract/index.js';
import { createMailService } from '../mail.service.js';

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
  const templates: MailTemplate[] = [];
  const service = createMailService({
    sender: { send },
    renderer: {
      render: (template, _locale, _name, _code, context) => {
        templates.push(template);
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
  const deliver = (
    recipient: MailSendJob['recipient'] = { kind: 'user', userId: USER_ID },
    template: MailTemplate = RESET,
  ) => service.deliver({ recipient, template });
  return { send, contexts, templates, deliver };
}

const answering = (refusal: PlayRefusal | null) => {
  const checkPlay = vi.fn(async () => refusal);
  const isRestricted = vi.fn(async () => refusal !== null);
  return { checkPlay, isRestricted, port: { isRestricted, checkPlay } };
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

  it('asks play eligibility once for a welcome mail it keeps promotions on', async () => {
    const { checkPlay, isRestricted, port } = answering(null);
    const { contexts, templates, deliver } = setup(port);
    await deliver(undefined, { key: 'welcome', data: { promotionsEligible: true } });
    expect(checkPlay).toHaveBeenCalledOnce();
    expect(isRestricted).not.toHaveBeenCalled();
    expect(templates).toEqual([{ key: 'welcome', data: { promotionsEligible: true } }]);
    expect(contexts).toEqual([{ playRestricted: false }]);
  });

  it('asks play eligibility once for a welcome mail it turns promotions off', async () => {
    const { checkPlay, isRestricted, port } = answering('account_suspended');
    const { contexts, templates, deliver } = setup(port);
    await deliver(undefined, { key: 'welcome', data: { promotionsEligible: true } });
    expect(checkPlay).toHaveBeenCalledOnce();
    expect(isRestricted).not.toHaveBeenCalled();
    expect(templates).toEqual([{ key: 'welcome', data: { promotionsEligible: false } }]);
    expect(contexts).toEqual([{ playRestricted: true }]);
  });

  it('asks play eligibility once for a play-again mail it sends', async () => {
    const { checkPlay, port } = answering(null);
    const { send, contexts, deliver } = setup(port);
    await deliver(undefined, { key: 'rgCoolingOffLifted', data: { initiatedBy: 'admin' } });
    expect(checkPlay).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(contexts).toEqual([{ playRestricted: false }]);
  });

  it('asks play eligibility once and rejects a play-again mail when the check throws', async () => {
    logError.mockClear();
    const checkPlay = vi.fn(async () => {
      throw new Error('db down');
    });
    const { send, deliver } = setup({ isRestricted: async () => false, checkPlay });
    await expect(
      deliver(undefined, { key: 'rgSelfExclusionLifted', data: { initiatedBy: 'admin' } }),
    ).rejects.toThrow('db down');
    expect(checkPlay).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledOnce();
  });
});
