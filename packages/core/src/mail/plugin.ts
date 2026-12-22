import {
  createCell,
  AUDIT_WRITER,
  EMAIL_SENDER,
  EMAIL_TEMPLATE_RENDERER,
  JOB_QUEUE,
  MAIL_DISPATCH,
  MAIL_RECIPIENT_DIRECTORY,
  PLAY_ELIGIBILITY,
} from '@openora/core/contracts';
import { createLogger } from '@openora/core/server';
import type { CoreTokenCatalog, Plugin, TypedContainer } from '@openora/core/server';
import { createMailService, type MailService } from './service/mail.service.js';
import { MIN_MAIL_ENCRYPTION_SECRET_LENGTH } from './service/mail-payload.service.js';
import { createDefaultEmailTemplateRenderer } from './adapters/default-email-template-renderer.js';
import { createStdoutEmailSender, isStdoutEmailSender } from './adapters/stdout-email-sender.js';
import { EncryptedMailSendJobSchema, MAIL_SEND_QUEUE } from './contract/index.js';

const logger = createLogger('mail');

export default {
  id: 'mail',
  optionalPorts: [
    {
      port: PLAY_ELIGIBILITY,
      without:
        'welcome mails never offer promotions, RG lifted mails are never sent, and every mail to a player renders as play-restricted',
    },
  ],
  controlPorts: [
    {
      port: AUDIT_WRITER,
      without: 'regulatory mails go out without an audit record',
      boundBy: 'audit',
    },
  ],
  register(ctx) {
    const encryptionSecret = process.env['AUTH_SECRET'] ?? '';
    if (encryptionSecret.length < MIN_MAIL_ENCRYPTION_SECRET_LENGTH) {
      throw new Error(
        `mail: AUTH_SECRET must be at least ${MIN_MAIL_ENCRYPTION_SECRET_LENGTH} characters - mail-send job payloads (OTPs, invitation tokens) are encrypted with it`,
      );
    }

    const service = createCell<MailService | null>(null);
    const mailService = (c: TypedContainer<CoreTokenCatalog>): MailService => {
      const existing = service.get();
      if (existing) {
        return existing;
      }
      const created = createMailService({
        sender: c.get(EMAIL_SENDER),
        renderer: c.get(EMAIL_TEMPLATE_RENDERER),
        directory: c.get(MAIL_RECIPIENT_DIRECTORY),
        jobQueue: c.get(JOB_QUEUE),
        audit: c.has(AUDIT_WRITER) ? c.get(AUDIT_WRITER) : null,
        encryptionSecret,
        playEligibility: c.has(PLAY_ELIGIBILITY) ? c.get(PLAY_ELIGIBILITY) : null,
      });
      service.set(created);
      return created;
    };

    ctx.provide(EMAIL_SENDER, () => createStdoutEmailSender());
    ctx.provide(EMAIL_TEMPLATE_RENDERER, () => createDefaultEmailTemplateRenderer());

    ctx.provide(MAIL_DISPATCH, (c) => {
      const svc = mailService(c);
      return {
        toUser: (input) => svc.enqueueToUser(input),
        toAddress: (input) => svc.enqueueToAddress(input),
      };
    });

    ctx.routers.add('mail', (c, options) => {
      if (options?.mounted !== false && isStdoutEmailSender(c.get(EMAIL_SENDER))) {
        const msg =
          'mail: no EMAIL_SENDER overlay bound. StdoutEmailSender only logs metadata and never ' +
          'delivers - bind a real EMAIL_SENDER (SMTP/SES/Postmark) in an overlay loaded after the mail plugin.';
        if (process.env['NODE_ENV'] === 'production') {
          throw new Error(msg);
        }
        logger.warn(msg);
      }
      mailService(c);
      return {};
    });

    ctx.jobs.worker({
      queue: MAIL_SEND_QUEUE,
      schema: EncryptedMailSendJobSchema,
      options: { concurrency: 5 },
      handler: async ({ payload, attempt }) => {
        const mail = service.get();
        if (!mail) {
          throw new Error('mail: service not constructed yet');
        }
        await mail.deliverEncrypted(payload, attempt);
      },
      onDeadLetter: (jobCtx, error) => {
        const mail = service.get();
        if (!mail) {
          logger.error({ err: error }, 'mail delivery exhausted retries before service init');
          return;
        }
        return mail.onEncryptedDeliveryExhausted(jobCtx.payload, error, jobCtx.attempt);
      },
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
