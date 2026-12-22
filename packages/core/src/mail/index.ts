export {
  createMailService,
  type MailService,
  type MailServiceDeps,
} from './service/mail.service.js';
export {
  createDefaultEmailTemplateRenderer,
  type DefaultEmailTemplateRenderer,
} from './adapters/default-email-template-renderer.js';
export {
  createStdoutEmailSender,
  isStdoutEmailSender,
  type StdoutEmailSender,
} from './adapters/stdout-email-sender.js';
export {
  MAIL_SEND_QUEUE,
  EncryptedMailSendJobSchema,
  MailSendJobSchema,
  MailRecipientSchema,
  type EncryptedMailSendJob,
  type MailSendJob,
  type MailRecipient,
} from './contract/index.js';
