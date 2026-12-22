import { sql, and, eq, inArray } from 'drizzle-orm';
import { foldAsync, walkPages } from '@openora/core/server';
import { type WalletJobRun, walletReconciliationFinding } from '../../schema/index.js';
import type { ReconciliationFindingInput } from '../reconciliation-finding/finding-values.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import type { CycleTally } from '../reconciliation/cycle-tally.js';
import type { ProjectionDriftCheck } from '../reconciliation/projection-drift-check.js';
import { closeFindings } from './close-findings.js';
import { fileAndAlert } from './file-and-alert.js';

const PROJECTION_FINDING_LABEL = 'ledger-projection';

const userOf = sql<string>`split_part(${walletReconciliationFinding.externalId}, ':', 1)`;

type ProjectionPass = {
  runId: WalletJobRun['runId'];
  check: ProjectionDriftCheck;
  tally: CycleTally;
};

type RepairBudget = { repairsLeft: number; attemptsLeft: number };

type ProjectionPage = Awaited<ReturnType<ProjectionDriftCheck['page']>>;

async function reportedUsers(
  deps: ReconciliationDeps,
  kind: ProjectionDriftCheck['kind'],
): Promise<Set<string>> {
  const rows = await deps.drizzle.db
    .select({ userId: userOf })
    .from(walletReconciliationFinding)
    .where(
      and(
        eq(walletReconciliationFinding.kind, kind),
        eq(walletReconciliationFinding.status, 'open'),
      ),
    );
  return new Set(rows.map((row) => row.userId));
}

async function recordDrift(
  deps: ReconciliationDeps,
  { runId, check, tally }: ProjectionPass,
  {
    snapshots,
    inStep,
    fresh,
  }: { snapshots: ProjectionPage['snapshots']; inStep: string[]; fresh: string[] },
): Promise<void> {
  const versionOf = new Map(snapshots.map((s) => [s.userId, s.version]));
  await deps.drizzle.db.transaction(async (txn) => {
    if (inStep.length > 0) {
      const closed = await closeFindings(deps, txn, {
        kind: check.kind,
        where: inArray(userOf, inStep),
        outcome: 'projection_caught_up',
        resolutionNote: 'the projection matched its owner after this was reported',
      });
      tally.add({ projectionFindingsClosed: closed });
    }
    const filed = await fileAndAlert(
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
    tally.add({ projectionDrifts: filed });
  });
}

async function failedRepairs(
  { runId, check, tally }: ProjectionPass,
  attempt: string[],
): Promise<number> {
  try {
    const failedPlayers = await check.repair(attempt);
    if (failedPlayers.length > 0) {
      tally.noteFailure(`${check.kind}:repair`, { runId, players: failedPlayers });
    }
    return failedPlayers.length;
  } catch (err) {
    tally.noteFailure(`${check.kind}:repair`, { err, runId });
    return attempt.length;
  }
}

async function repairWithinBudget(
  pass: ProjectionPass,
  pending: string[],
  budget: RepairBudget,
): Promise<{ budget: RepairBudget; deferred: number }> {
  const { repairsLeft, attemptsLeft } = budget;
  if (pending.length === 0 || repairsLeft <= 0 || attemptsLeft <= 0) {
    return { budget, deferred: pending.length };
  }
  const attempt = pending.slice(0, Math.min(repairsLeft, attemptsLeft));
  const failed = await failedRepairs(pass, attempt);
  return repairWithinBudget(pass, pending.slice(attempt.length), {
    repairsLeft: repairsLeft - (attempt.length - failed),
    attemptsLeft: attemptsLeft - attempt.length,
  });
}

async function reconcileProjectionPage(
  deps: ReconciliationDeps,
  pass: ProjectionPass,
  {
    page: { snapshots, behind, conflicting, catchUp },
    reported,
    budget,
  }: { page: ProjectionPage; reported: ReadonlySet<string>; budget: RepairBudget },
): Promise<{ budget: RepairBudget; deferred: number }> {
  const { runId, check, tally } = pass;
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
    await recordDrift(deps, pass, { snapshots, inStep, fresh });
  }
  if (behind.length > 0) {
    await catchUp().catch((err: unknown) =>
      tally.noteFailure(`${check.kind}:catch_up`, { err, runId, players: behind.length }),
    );
  }
  return repairWithinBudget(pass, conflicting, budget);
}

export async function reconcileProjection(
  deps: ReconciliationDeps,
  { batchSize, ...pass }: ProjectionPass & { batchSize: number },
): Promise<void> {
  const { runId, check, tally } = pass;
  const reported = await reportedUsers(deps, check.kind);
  const pages = walkPages({
    read: (after: string | null) => check.page(after, batchSize),
    next: (page) => page.snapshots.at(-1)?.userId,
  });
  const { deferred } = await foldAsync(pages, {
    seed: { budget: { repairsLeft: batchSize, attemptsLeft: 2 * batchSize }, deferred: 0 },
    step: async (state, page) => {
      if (page.snapshots.length === 0) {
        return state;
      }
      const repaired = await reconcileProjectionPage(deps, pass, {
        page,
        reported,
        budget: state.budget,
      });
      return { budget: repaired.budget, deferred: state.deferred + repaired.deferred };
    },
  });
  if (deferred > 0) {
    tally.add({ projectionRepairsDeferred: deferred });
    reconciliationLogger.warn(
      { runId, kind: check.kind, deferred },
      'reconciliation: owner re-publishes capped, the rest wait for the next cycle',
    );
  }
}
