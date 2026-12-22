import { sql, and, eq, inArray } from 'drizzle-orm';
import { type WalletJobRun, walletReconciliationFinding } from '../../schema/index.js';
import type { ReconciliationFindingInput } from '../reconciliation-finding/finding-values.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { noteFailure } from '../reconciliation/note-failure.js';
import type { ProjectionDriftCheck } from '../reconciliation/projection-drift-check.js';
import { closeFindings } from './close-findings.js';
import { fileAndAlert } from './file-and-alert.js';

const PROJECTION_FINDING_LABEL = 'ledger-projection';

export async function reconcileProjection(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  check: ProjectionDriftCheck,
  batchSize: number,
  counts: {
    projectionDrifts: number;
    projectionFindingsClosed: number;
    projectionRepairsDeferred: number;
    failedChecks: string[];
  },
): Promise<void> {
  const userOf = sql<string>`split_part(${walletReconciliationFinding.externalId}, ':', 1)`;
  const reported = new Set(
    (
      await deps.drizzle.db
        .select({ userId: userOf })
        .from(walletReconciliationFinding)
        .where(
          and(
            eq(walletReconciliationFinding.kind, check.kind),
            eq(walletReconciliationFinding.status, 'open'),
          ),
        )
    ).map((row) => row.userId),
  );
  let repairsLeft = batchSize;
  let attemptsLeft = 2 * batchSize;
  let deferred = 0;
  let after: string | null = null;
  for (;;) {
    const { snapshots, behind, conflicting, catchUp } = await check.page(after, batchSize);
    if (snapshots.length === 0) {
      break;
    }
    const drifting = [...behind, ...conflicting];
    const isDrifting = new Set(drifting);
    const inStep = snapshots
      .map((snapshot) => snapshot.userId)
      .filter((userId) => reported.has(userId) && !isDrifting.has(userId));
    const fresh = drifting.filter((userId) => !reported.has(userId));
    if (fresh.length > 0) {
      reconciliationLogger.error(
        { runId, kind: check.kind, players: fresh.length, behind: behind.length },
        'reconciliation: a ledger projection drifted from its owner; repairing',
      );
    }
    if (inStep.length > 0 || fresh.length > 0) {
      const versionOf = new Map(snapshots.map((s) => [s.userId, s.version]));
      await deps.drizzle.db.transaction(async (txn) => {
        if (inStep.length > 0) {
          counts.projectionFindingsClosed += await closeFindings(
            deps,
            txn,
            check.kind,
            inArray(userOf, inStep),
            'projection_caught_up',
            'the projection matched its owner after this was reported',
          );
        }
        counts.projectionDrifts += await fileAndAlert(
          deps,
          txn,
          runId,
          fresh.map(
            (userId): ReconciliationFindingInput => ({
              runId,
              providerName: PROJECTION_FINDING_LABEL,
              kind: check.kind,
              externalId: `${userId}:${runId}`,
              detail: `the ledger projection is off the owner's version ${versionOf.get(userId)}`,
            }),
          ),
        );
      });
    }
    if (behind.length > 0) {
      await catchUp().catch((err: unknown) =>
        noteFailure(counts, `${check.kind}:catch_up`, { err, runId, players: behind.length }),
      );
    }
    let pending = conflicting;
    while (pending.length > 0 && repairsLeft > 0 && attemptsLeft > 0) {
      const attempt = pending.slice(0, Math.min(repairsLeft, attemptsLeft));
      pending = pending.slice(attempt.length);
      attemptsLeft -= attempt.length;
      let failed = attempt.length;
      try {
        const failedPlayers = await check.repair(attempt);
        failed = failedPlayers.length;
        if (failed > 0) {
          noteFailure(counts, `${check.kind}:repair`, { runId, players: failedPlayers });
        }
      } catch (err) {
        noteFailure(counts, `${check.kind}:repair`, { err, runId });
      }
      repairsLeft -= attempt.length - failed;
    }
    deferred += pending.length;
    after = snapshots.at(-1)?.userId ?? null;
  }
  if (deferred > 0) {
    counts.projectionRepairsDeferred += deferred;
    reconciliationLogger.warn(
      { runId, kind: check.kind, deferred },
      'reconciliation: owner re-publishes capped, the rest wait for the next cycle',
    );
  }
}
