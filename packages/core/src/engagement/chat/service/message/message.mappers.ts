import {
  MONEY_SCALE,
  type ChatSystemMessage,
  CommandMetadataSchema,
} from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import type { chatMessage } from '../../schema/index.js';
import { chatLogger } from '../shared/chat-logger.js';

export function toMessage(record: typeof chatMessage.$inferSelect) {
  return serializeRow(record, { dateFields: ['createdAt'] });
}

const COMMAND_METADATA_MONEY_KEYS = ['amount', 'perRecipient'] as const;

export function canonicalizeMoneyString(value: string): string {
  if (!/^\d+\.\d+$/.test(value)) {
    return value;
  }
  const [whole, fraction] = value.split('.') as [string, string];
  if (fraction.length <= MONEY_SCALE) {
    return value;
  }
  const trimmed = fraction.slice(0, MONEY_SCALE).replace(/0+$/, '');
  return trimmed ? `${whole}.${trimmed}` : whole;
}

export function sanitizeCommandMetadata(metadata: unknown): unknown {
  if (!metadata || typeof metadata !== 'object') {
    return metadata;
  }
  const entries = Object.entries(metadata as Record<string, unknown>).map(([key, value]) =>
    (COMMAND_METADATA_MONEY_KEYS as readonly string[]).includes(key) && typeof value === 'string'
      ? [key, canonicalizeMoneyString(value)]
      : [key, value],
  );
  return Object.fromEntries(entries);
}

export function toSystemMessage(record: typeof chatMessage.$inferSelect): ChatSystemMessage | null {
  const message = toMessage(record);
  const metadata = CommandMetadataSchema.safeParse(sanitizeCommandMetadata(message.metadata));
  if (!metadata.success) {
    chatLogger.warn(
      { messageId: record.id, issues: metadata.error.issues.slice(0, 3) },
      'system message metadata no longer matches its contract, omitted',
    );
    return null;
  }
  return { ...message, metadata: metadata.data, actorId: message.userId } as ChatSystemMessage;
}
