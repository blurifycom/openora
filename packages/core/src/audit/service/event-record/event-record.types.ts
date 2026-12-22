import type { DomainEventPayload } from '@openora/core/contracts';
import type { SUBSCRIBED_TOPICS } from '../../contract/event-record/subscribed-topics.js';
import type { RecordInput } from '../outbox/outbox-entry.js';
import type { DEFAULT_RECORD_TOPICS } from './default-record-topics.js';

export type SubscribedTopic = (typeof SUBSCRIBED_TOPICS)[number];

export type MappedTopic = Exclude<SubscribedTopic, (typeof DEFAULT_RECORD_TOPICS)[number]>;

export type EventRecordOverrides = Partial<Omit<RecordInput, 'action'>>;

export type EventRecordMappers<Domain extends string = string> = {
  [Topic in Extract<MappedTopic, `${Domain}.${string}`>]: (
    payload: DomainEventPayload<Topic>,
  ) => EventRecordOverrides;
};
