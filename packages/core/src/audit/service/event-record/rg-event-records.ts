import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const rgActionRecord = (
  p: DomainEventPayload<
    | 'rg.limit.set'
    | 'rg.limit.change_requested'
    | 'rg.limit.change_confirmed'
    | 'rg.limit.change_cancelled'
    | 'rg.cooling_off.activated'
    | 'rg.self_exclusion.activated'
    | 'rg.self_exclusion.lifted'
    | 'rg.cooling_off.lifted'
  >,
): EventRecordOverrides => ({
  actorType: 'initiatedBy' in p ? p.initiatedBy : 'admin',
  actorId: p.actorId,
  resourceType: 'player',
  resourceId: p.playerId,
  before: null,
});

const limitChangeRecord = (
  p: DomainEventPayload<'rg.limit.set' | 'rg.limit.change_confirmed'>,
): EventRecordOverrides => ({
  ...rgActionRecord(p),
  before: {
    amount: p.previousAmount,
    minutes: p.previousMinutes,
    currency: p.previousCurrency ?? null,
  },
});

const liftedRecord = (
  p: DomainEventPayload<'rg.self_exclusion.lifted' | 'rg.cooling_off.lifted'>,
): EventRecordOverrides => ({ ...rgActionRecord(p), before: { status: 'active' } });

export const RG_EVENT_RECORDS = {
  'rg.limit.set': limitChangeRecord,
  'rg.limit.change_requested': rgActionRecord,
  'rg.limit.change_confirmed': limitChangeRecord,
  'rg.limit.change_cancelled': rgActionRecord,
  'rg.cooling_off.activated': rgActionRecord,
  'rg.self_exclusion.activated': rgActionRecord,
  'rg.self_exclusion.lifted': liftedRecord,
  'rg.cooling_off.lifted': liftedRecord,
  'rg.limit.change_expired': (p) => ({
    resourceType: 'player',
    resourceId: p.playerId,
    before: { pendingAmount: p.requestedAmount },
  }),
  'rg.cooling_off.expired': (p) => ({
    resourceType: 'player',
    resourceId: p.playerId,
    before: { status: 'active' },
  }),
  'rg.exclusion.login_blocked': (p) => ({
    resourceType: 'player',
    resourceId: p.playerId,
    result: 'failure',
  }),
} satisfies EventRecordMappers<'rg'>;
