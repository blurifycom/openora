import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import {
  AUDIT_WRITER,
  EMAIL_SENDER,
  EMAIL_TEMPLATE_RENDERER,
  JOB_QUEUE,
  MAIL_DISPATCH,
  MAIL_RECIPIENT_DIRECTORY,
  PLAY_ELIGIBILITY,
  type MailDispatchPort,
} from '@openora/core/contracts';
import { MailService } from '@openora/core/mail';
import { globalStore } from './global-store.js';

type MailState = {
  attempts: Map<string, number>;
  down: Set<string>;
};

const MAIL_STORE = Symbol.for('openora.testing.mail-dispatch');
const isMailState = (value: unknown): value is MailState =>
  typeof value === 'object' && value !== null && 'attempts' in value && 'down' in value;
const state = globalStore(
  MAIL_STORE,
  isMailState,
  (): MailState => ({ attempts: new Map(), down: new Set() }),
);

export const mailDispatchDownFor = (userId: string) => {
  state.down.add(userId);
};

export const mailDispatchUp = (userId: string) => {
  state.down.delete(userId);
};

export const resetMail = () => {
  state.attempts.clear();
  state.down.clear();
};

export const mailAttempts = (userId: string) => state.attempts.get(userId) ?? 0;

export default {
  id: 'testing-mail-dispatch',
  dependsOn: ['mail'],
  register(ctx) {
    ctx.provide(MAIL_DISPATCH, (c) => {
      const service = new MailService({
        sender: c.get(EMAIL_SENDER),
        renderer: c.get(EMAIL_TEMPLATE_RENDERER),
        directory: c.get(MAIL_RECIPIENT_DIRECTORY),
        jobQueue: c.get(JOB_QUEUE),
        audit: c.has(AUDIT_WRITER) ? c.get(AUDIT_WRITER) : null,
        encryptionSecret: process.env['AUTH_SECRET'] ?? '',
        playEligibility: c.has(PLAY_ELIGIBILITY) ? c.get(PLAY_ELIGIBILITY) : null,
      });
      return {
        async toUser(input) {
          state.attempts.set(input.userId, mailAttempts(input.userId) + 1);
          if (state.down.has(input.userId)) {
            throw new Error(`mail queue rejected ${input.userId}: vendor outage`);
          }
          await service.enqueueToUser(input);
        },
        toAddress: (input) => service.enqueueToAddress(input),
      } satisfies MailDispatchPort;
    });
  },
} satisfies Plugin<CoreTokenCatalog>;
