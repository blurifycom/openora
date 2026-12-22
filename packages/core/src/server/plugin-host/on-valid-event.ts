import {
  domainEventSchemas,
  type DomainEventName,
  type DomainEventPayload,
  type EventEnvelope,
  type TokenCatalog,
} from '@openora/core/contracts';
import type { ModuleRegistry } from './define-plugin.js';

export function onValidEvent<K extends DomainEventName, C extends TokenCatalog>(
  events: ModuleRegistry<C>['events'],
  topic: K,
  handler: (payload: DomainEventPayload<K>, envelope?: EventEnvelope) => void | Promise<void>,
): void {
  events.on(topic, async (payload: unknown, envelope) => {
    const parsed = domainEventSchemas[topic].safeParse(payload);
    if (parsed.success) {
      await handler(parsed.data as DomainEventPayload<K>, envelope);
    }
  });
}
