import { createLogger } from '@openora/core/server';
import type { EmailMessage, EmailSenderPort } from '@openora/core/contracts';

const logger = createLogger('mail');

async function sendToStdout(message: EmailMessage): Promise<void> {
  logger.info(
    { to: message.to, subject: message.subject, bytes: message.html.length },
    'mock email delivery (no EMAIL_SENDER overlay bound)',
  );
}

export function createStdoutEmailSender() {
  return { send: sendToStdout } satisfies EmailSenderPort;
}

export function isStdoutEmailSender(sender: EmailSenderPort): boolean {
  return sender.send === sendToStdout;
}

export type StdoutEmailSender = ReturnType<typeof createStdoutEmailSender>;
