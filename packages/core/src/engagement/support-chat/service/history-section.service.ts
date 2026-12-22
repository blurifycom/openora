import * as z from 'zod';
import {
  type SupportHistoryItem,
  SUPPORT_TICKET_STATUSES,
  SUPPORT_CHAT_STATUSES,
  SupportHistoryItemSchema,
  type SupportHistoryUnavailableReason,
} from '@openora/core/contracts';
import { type UnavailableCause, unavailableReasonOf, reasonOf } from './provider-reason.service.js';

const STATUSES_OF: Record<SupportHistoryItem['kind'], ReadonlySet<SupportHistoryItem['status']>> = {
  ticket: new Set(SUPPORT_TICKET_STATUSES),
  chat: new Set(SUPPORT_CHAT_STATUSES),
};

const SupportHistoryItemsSchema = z.array(SupportHistoryItemSchema);

export type Section = {
  state: 'ok' | 'unavailable';
  items: SupportHistoryItem[];
  reason: SupportHistoryUnavailableReason | null;
};

export async function readSection(
  kind: SupportHistoryItem['kind'],
  read: () => Promise<unknown>,
  onUnavailable: (cause: UnavailableCause) => void,
): Promise<Section> {
  const unavailable = (cause: UnavailableCause): Section => {
    onUnavailable(cause);
    return { state: 'unavailable', items: [], reason: unavailableReasonOf(cause) };
  };
  let answer: unknown;
  try {
    answer = await read();
  } catch (err) {
    return unavailable(reasonOf(err));
  }
  let parsed: ReturnType<typeof SupportHistoryItemsSchema.safeParse>;
  try {
    parsed = SupportHistoryItemsSchema.safeParse(answer);
  } catch {
    return unavailable('malformed answer');
  }
  if (!parsed.success) {
    return unavailable('malformed answer');
  }
  const statuses = STATUSES_OF[kind];
  if (parsed.data.some((item) => item.kind !== kind || !statuses.has(item.status))) {
    return unavailable(`answered an item that is not a ${kind}`);
  }
  return {
    state: 'ok',
    reason: null,
    items: parsed.data.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
  };
}
