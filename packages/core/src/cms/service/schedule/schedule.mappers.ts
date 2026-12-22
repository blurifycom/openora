import type { Uuid } from '@openora/core/contracts';

export function toBannerSchedule(record: {
  id: string;
  bannerConfigurationId: Uuid;
  startsAt: Date;
  endsAt: Date;
  createdBy: string;
  createdAt: Date;
}) {
  return {
    id: record.id,
    bannerConfigurationId: record.bannerConfigurationId,
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
  };
}

export const toScheduleEvent = (
  record: { id: string; bannerConfigurationId: Uuid; startsAt: Date; endsAt: Date },
  placement: string,
) => ({
  bannerScheduleId: record.id,
  bannerConfigurationId: record.bannerConfigurationId,
  placement,
  startsAt: record.startsAt.toISOString(),
  endsAt: record.endsAt.toISOString(),
});
