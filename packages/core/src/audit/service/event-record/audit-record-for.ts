import type { DomainEventPayload, EventEnvelope } from '@openora/core/contracts';
import { SUBSCRIBED_TOPICS } from '../../contract/event-record/subscribed-topics.js';
import type { RecordInput } from '../outbox/outbox-entry.js';
import { CHAT_EVENT_RECORDS } from './chat-event-records.js';
import { CMS_EVENT_RECORDS } from './cms-event-records.js';
import { COMPLIANCE_EVENT_RECORDS } from './compliance-event-records.js';
import { DEFAULT_RECORD_TOPICS } from './default-record-topics.js';
import type {
  EventRecordMappers,
  EventRecordOverrides,
  MappedTopic,
  SubscribedTopic,
} from './event-record.types.js';
import { GAMING_CATEGORY_EVENT_RECORDS } from './gaming-category-event-records.js';
import { GAMING_EVENT_RECORDS } from './gaming-event-records.js';
import { IAM_EVENT_RECORDS } from './iam-event-records.js';
import { IDENTITY_EVENT_RECORDS } from './identity-event-records.js';
import { isRecord } from '../shared/is-record.js';
import { LOBBY_EVENT_RECORDS } from './lobby-event-records.js';
import { NOTIFICATIONS_EVENT_RECORDS } from './notifications-event-records.js';
import { PLAYER_EVENT_RECORDS } from './player-event-records.js';
import { RG_EVENT_RECORDS } from './rg-event-records.js';
import { SOCIAL_EVENT_RECORDS } from './social-event-records.js';
import { TAG_EVENT_RECORDS } from './tag-event-records.js';
import { WALLET_EVENT_RECORDS } from './wallet-event-records.js';

const EVENT_RECORDS: EventRecordMappers = {
  ...CHAT_EVENT_RECORDS,
  ...CMS_EVENT_RECORDS,
  ...COMPLIANCE_EVENT_RECORDS,
  ...GAMING_CATEGORY_EVENT_RECORDS,
  ...GAMING_EVENT_RECORDS,
  ...IAM_EVENT_RECORDS,
  ...IDENTITY_EVENT_RECORDS,
  ...LOBBY_EVENT_RECORDS,
  ...NOTIFICATIONS_EVENT_RECORDS,
  ...PLAYER_EVENT_RECORDS,
  ...RG_EVENT_RECORDS,
  ...SOCIAL_EVENT_RECORDS,
  ...TAG_EVENT_RECORDS,
  ...WALLET_EVENT_RECORDS,
};

const SUBSCRIBED: ReadonlySet<string> = new Set(SUBSCRIBED_TOPICS);
const DEFAULT_ONLY: ReadonlySet<string> = new Set(DEFAULT_RECORD_TOPICS);
const FAILURE_TOPIC = /\.(failed|rejected|declined)$/;

function isSubscribed(topic: string): topic is SubscribedTopic {
  return SUBSCRIBED.has(topic);
}

function isMapped(topic: SubscribedTopic): topic is MappedTopic {
  return !DEFAULT_ONLY.has(topic);
}

function isPayloadOf<Topic extends MappedTopic>(
  payload: unknown,
): payload is DomainEventPayload<Topic> {
  return isRecord(payload);
}

function overridesFor<Topic extends MappedTopic>(
  topic: Topic,
  payload: unknown,
): EventRecordOverrides {
  return isPayloadOf<Topic>(payload) ? EVENT_RECORDS[topic](payload) : {};
}

const stringOrNull = (value: unknown) => (typeof value === 'string' ? value : null);

export function auditRecordFor(
  topic: string,
  payload: unknown,
  envelope: Pick<EventEnvelope, 'correlationId'> | undefined,
): RecordInput | null {
  if (!isSubscribed(topic) || !isRecord(payload) || payload['auditRecorded'] === true) {
    return null;
  }
  const record: RecordInput = {
    actorType: 'system',
    action: topic,
    resourceType: topic.split('.')[0] ?? topic,
    resourceId: null,
    after: payload,
    result: FAILURE_TOPIC.test(topic) ? 'failure' : 'success',
    ip: stringOrNull(payload['ip']),
    userAgent: stringOrNull(payload['userAgent']),
    ...(isMapped(topic) ? overridesFor(topic, payload) : {}),
  };
  return { ...record, correlationId: record.correlationId ?? envelope?.correlationId ?? null };
}
