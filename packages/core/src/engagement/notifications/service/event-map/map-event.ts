import {
  domainEventSchemas,
  type DomainEventName,
  type DomainEventPayload,
  type MailTemplate,
} from '@openora/core/contracts';
import type {
  CreateNotificationInput,
  NOTIFICATION_PARAM_KEYS,
  NotificationData,
  NotificationType,
} from '../../contract/index.js';

export type NotificationMapEntry = {
  event: DomainEventName;
  parse: (payload: unknown) => unknown;
  buildNotification: (data: unknown) => CreateNotificationInput;
  buildEmail: (data: unknown, occurredAt: string) => MailTemplate | null;
  securityAlert: boolean;
};

export function compactData(
  fields: Record<string, string | null | undefined>,
): Record<string, string> | null {
  const entries = Object.entries(fields).filter(
    (entry): entry is [string, string] => entry[1] !== null && entry[1] !== undefined,
  );
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

type ParamKeys<T extends NotificationType> = (typeof NOTIFICATION_PARAM_KEYS)[T];

type NotificationParamsOf<T extends NotificationType> = [
  ParamKeys<T>['required'][number] | ParamKeys<T>['optional'][number],
] extends [never]
  ? Record<string, never>
  : Record<ParamKeys<T>['required'][number], string> &
      Partial<Record<ParamKeys<T>['optional'][number], string | null>>;

export function notificationInput<T extends NotificationType>(input: {
  userId: CreateNotificationInput['userId'];
  type: T;
  params: NotificationParamsOf<T>;
  data?: NotificationData | null;
}): CreateNotificationInput {
  return {
    userId: input.userId,
    type: input.type,
    params: compactData(input.params),
    data: input.data ?? null,
  };
}

export function mapEvent<K extends DomainEventName>(
  event: K,
  buildNotification: (payload: DomainEventPayload<K>) => CreateNotificationInput,
  options?: {
    email: (payload: DomainEventPayload<K>, occurredAt: string) => MailTemplate | null;
    securityAlert?: boolean;
  },
): NotificationMapEntry {
  return {
    event,
    parse: (payload) => {
      const parsed = domainEventSchemas[event].safeParse(payload);
      return parsed.success ? parsed.data : null;
    },
    buildNotification: (data) => buildNotification(data as DomainEventPayload<K>),
    buildEmail: (data, occurredAt) =>
      options?.email ? options.email(data as DomainEventPayload<K>, occurredAt) : null,
    securityAlert: options?.securityAlert ?? false,
  };
}
