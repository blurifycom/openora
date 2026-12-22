import type { PlayEligibilitySnapshot, User } from '@openora/core/contracts';

type ProjectedState = {
  rgBlocked: boolean;
  rgBlockedUntil: Date | null;
  isActive: boolean;
  banned: boolean | null;
  banExpires: Date | null;
  status: PlayEligibilitySnapshot['status'];
  version: number;
};

export function snapshotOf(userId: User['id'], state: ProjectedState): PlayEligibilitySnapshot {
  return {
    ...state,
    userId,
    banned: state.banned === true,
    rgBlockedUntil: state.rgBlockedUntil?.toISOString() ?? null,
    banExpires: state.banExpires?.toISOString() ?? null,
  };
}

export const snapshotState = (s: PlayEligibilitySnapshot) => ({
  ...s,
  rgBlockedUntil: s.rgBlockedUntil === null ? null : new Date(s.rgBlockedUntil),
  banExpires: s.banExpires === null ? null : new Date(s.banExpires),
});
