import type { DomainEventPayload, Uuid } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const bannerScheduleRecord = (
  p: DomainEventPayload<'cms.banner.schedule.created' | 'cms.banner.schedule.updated'>,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId,
  resourceType: 'banner_schedule',
  resourceId: p.bannerScheduleId,
  after: {
    bannerConfigurationId: p.bannerConfigurationId,
    placement: p.placement,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
  },
});

const pageRecord = (
  p: DomainEventPayload<'cms.page.created' | 'cms.page.updated' | 'cms.page.deleted'>,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId,
  resourceType: 'page',
  resourceId: p.pageId,
});

const bannerRecord = (actorId: Uuid, resourceId: Uuid | string): EventRecordOverrides => ({
  actorType: 'admin',
  actorId,
  resourceType: 'banner',
  resourceId,
});

const bannerConfigurationRecord = (
  p: DomainEventPayload<
    | 'cms.banner.configuration.created'
    | 'cms.banner.configuration.deleted'
    | 'cms.banner.configuration.set_default'
  >,
) => bannerRecord(p.actorId, p.bannerConfigurationId);

const bannerImageRecord = (
  p: DomainEventPayload<'cms.banner.image.set' | 'cms.banner.image.deleted'>,
) => bannerRecord(p.actorId, p.bannerImageId);

export const CMS_EVENT_RECORDS = {
  'cms.banner.schedule.created': bannerScheduleRecord,
  'cms.banner.schedule.updated': (p) => ({ ...bannerScheduleRecord(p), before: p.before }),
  'cms.page.created': pageRecord,
  'cms.page.updated': pageRecord,
  'cms.page.deleted': pageRecord,
  'cms.banner.configuration.created': bannerConfigurationRecord,
  'cms.banner.configuration.deleted': bannerConfigurationRecord,
  'cms.banner.configuration.set_default': bannerConfigurationRecord,
  'cms.banner.configuration.unset_default': (p) =>
    bannerRecord(p.actorId, p.previousBannerConfigurationId ?? p.placement),
  'cms.banner.image.set': bannerImageRecord,
  'cms.banner.image.deleted': bannerImageRecord,
  'cms.banner.slots.reordered': (p) => ({
    ...bannerRecord(p.actorId, p.bannerConfigurationId),
    after: { changes: p.changes },
  }),
} satisfies EventRecordMappers<'cms'>;
