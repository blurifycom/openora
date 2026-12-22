import type { WalletReconciliationFindingKind } from '@openora/core/contracts';
import type { ProjectionComparison } from '../ledger-play-eligibility/reconcile-eligibility.js';

type ProjectionDriftKind = Extract<
  WalletReconciliationFindingKind,
  'play_eligibility_drift' | 'rg_limits_drift'
>;

type OwnerSnapshot = { userId: string; version: number };

export type ProjectionDriftCheck = {
  kind: ProjectionDriftKind;
  page(after: string | null, limit: number): Promise<ProjectionDriftPage>;
  repair(userIds: readonly string[]): Promise<string[]>;
};

type ProjectionDriftPage = {
  snapshots: OwnerSnapshot[];
  behind: string[];
  conflicting: string[];
  catchUp(): Promise<unknown>;
};

export function projectionDriftCheck<S extends OwnerSnapshot>(
  kind: ProjectionDriftKind,
  source: {
    page(after: string | null, limit: number): Promise<S[]>;
    snapshots(userIds: readonly string[]): Promise<S[]>;
    repair(userIds: readonly string[]): Promise<string[]>;
  },
  projection: {
    compare(snapshots: readonly S[]): Promise<ProjectionComparison>;
    reconcile(snapshots: readonly S[]): Promise<number>;
  },
): ProjectionDriftCheck {
  return {
    kind,
    page: async (after, limit) => {
      const snapshots = await source.page(after, limit);
      const { behind, differing, ahead } = await projection.compare(snapshots);
      const stillAhead = new Set(
        ahead.length === 0 ? [] : (await projection.compare(await source.snapshots(ahead))).ahead,
      );
      const lagging = new Set(behind);
      return {
        snapshots,
        behind,
        conflicting: [...differing, ...ahead.filter((id) => stillAhead.has(id))],
        catchUp: () => projection.reconcile(snapshots.filter((s) => lagging.has(s.userId))),
      };
    },
    repair: (userIds) => source.repair(userIds),
  };
}
