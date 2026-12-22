import * as z from 'zod';
import {
  AUDIT_WRITER,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  LOGIN_ENFORCEMENT,
  MAIL_DISPATCH,
  MINUTE_MS,
  RG_LIMIT_LEDGER,
  queue,
  resolveWalletCurrencies,
  type JobQueueAdapter,
  type RgExclusionReader,
  type RgLimitsSourcePort,
  type SessionLimitClockPort,
} from '@openora/core/contracts';
import {
  DRIZZLE,
  EVENT_BUS,
  onValidEvent,
  optionalPort,
  projectionHeartbeatArmed,
  projectionHeartbeatEveryMs,
  retryUntilDone,
  type DrizzleTx,
} from '@openora/core/server';
import { getActiveExclusions } from '../service/rg-exclusion/get-active-exclusions.js';
import { createRgDeps } from '../service/rg-limit/deps.js';
import { backfillRgLimits } from '../service/rg-projection/backfill-rg-limits.js';
import { createRgLimitsPublisher } from '../service/rg-projection/create-rg-limits-publisher.js';
import { readSnapshots } from '../service/rg-projection/read-snapshots.js';
import {
  republishRgLimits,
  republishSessionLimitNow,
  requestRgLimitsRepair,
  stopSessionLimitClock,
} from '../service/rg-projection/republish-rg-limits.js';
import { rgLimitsPage } from '../service/rg-projection/rg-limits-page.js';
import {
  complianceLogger,
  pivotCurrencyOf,
  platformConfigOf,
  startedRuntime,
  type ComplianceContainer,
  type CompliancePluginContext,
  type ComplianceRuntimeReader,
  type RgLimitsOwner,
} from './shared.js';

const RECENT_LIMIT_CHANGE_MS = 10 * MINUTE_MS;
const RG_LIMITS_HEARTBEAT_QUEUE = queue('compliance-ledger-heartbeat');

export function rgDepsOf(c: ComplianceContainer) {
  const config = platformConfigOf(c);
  return createRgDeps({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    loginEnforcement: c.get(LOGIN_ENFORCEMENT),
    identityReader: c.get(IDENTITY_READER),
    mailDispatch: optionalPort(c, MAIL_DISPATCH),
    audit: optionalPort(c, AUDIT_WRITER),
    rates: c.get(EXCHANGE_RATE_READER),
    pivotCurrency: pivotCurrencyOf(c),
    walletCurrencies: resolveWalletCurrencies(config?.wallet),
    limitsLedger: c.get(RG_LIMIT_LEDGER),
    staffCanLiftCoolingOff: config?.responsibleGambling.staffCanLiftCoolingOff,
    selfExclusionReactivationDelayHours:
      config?.responsibleGambling.selfExclusionReactivationDelayHours,
  });
}

const publisherOf = (c: ComplianceContainer) =>
  createRgLimitsPublisher(c.get(RG_LIMIT_LEDGER), c.get(EVENT_BUS));

export const rgLimitsSourceOf = (
  c: ComplianceContainer,
  runtime: ComplianceRuntimeReader,
): RgLimitsSourcePort => ({
  page: (after, limit) => rgLimitsPage(c.get(DRIZZLE).db, after, limit),
  snapshots: (userIds) => readSnapshots(c.get(DRIZZLE).db, userIds),
  repair: (userIds) => {
    const owner = runtime()?.limitsOwner;
    return owner
      ? owner.republish(userIds)
      : requestRgLimitsRepair(c.get(DRIZZLE).db, c.get(EVENT_BUS), userIds);
  },
});

export function sessionLimitClockOf(c: ComplianceContainer): SessionLimitClockPort {
  const events = c.get(EVENT_BUS);
  const publisher = publisherOf(c);
  return {
    signInsEnded: (tx, userId) => stopSessionLimitClock(tx as DrizzleTx, publisher, events, userId),
  };
}

export const rgExclusionReaderOf = (c: ComplianceContainer): RgExclusionReader => ({
  getExclusionState: async (userId, tx) => {
    const { selfExclusion, coolingOff } = await getActiveExclusions(rgDepsOf(c), userId, tx);
    return { isSelfExcluded: selfExclusion !== null, isCoolingOff: coolingOff !== null };
  },
});

export function rgLimitsOwnerOf(c: ComplianceContainer): RgLimitsOwner {
  const { db } = c.get(DRIZZLE);
  const publisher = publisherOf(c);
  return {
    republish: (userIds) => republishRgLimits(db, publisher, userIds),
    republishSession: (userId) => republishSessionLimitNow(db, publisher, userId),
    healRecent: () =>
      backfillRgLimits(db, c.get(RG_LIMIT_LEDGER), {
        changedSince: new Date(Date.now() - RECENT_LIMIT_CHANGE_MS),
        events: c.get(EVENT_BUS),
      }),
  };
}

export function wireRgLimitEvents(
  { events }: CompliancePluginContext,
  runtime: ComplianceRuntimeReader,
): void {
  onValidEvent(events, 'compliance.rg_limits.repair_requested', async ({ userIds }) => {
    const { limitsOwner } = startedRuntime(runtime);
    if (!limitsOwner) {
      throw new Error('compliance: a limits repair arrived on a process without its routes');
    }
    const failed = await limitsOwner.republish(userIds);
    if (failed.length > 0) {
      complianceLogger.error(
        { failed: failed.length, requested: userIds.length },
        'compliance: limits repair left players unpublished until reconciliation requests it again',
      );
    }
  });

  onValidEvent(events, 'identity.authentication.succeeded', async ({ userId }) => {
    await runtime()?.limitsOwner?.republishSession(userId);
  });
}

export function wireRgLimitJobs(
  { jobs }: CompliancePluginContext,
  runtime: ComplianceRuntimeReader,
): void {
  jobs.worker({
    queue: RG_LIMITS_HEARTBEAT_QUEUE,
    schema: z.object({}),
    handler: () => startedRuntime(runtime).heartbeat(),
  });
}

export function backfillRgLimitsAtBoot(c: ComplianceContainer): void {
  const abort = new AbortController();
  c.onDispose(() => abort.abort());
  const { db } = c.get(DRIZZLE);
  const ledger = c.get(RG_LIMIT_LEDGER);
  const events = c.get(EVENT_BUS);
  void retryUntilDone(() => backfillRgLimits(db, ledger, { signal: abort.signal, events }), {
    signal: abort.signal,
    onFailure: (err, retryInMs) =>
      complianceLogger.error(
        { err, retryInMs },
        'compliance: rg limits boot backfill failed, retrying',
      ),
  }).then((written) => {
    if (written) {
      complianceLogger.info(
        { written },
        'compliance: rg limits backfilled into the ledger at boot',
      );
    }
  });
}

export function scheduleRgLimitsHeartbeat(c: ComplianceContainer, jobQueue: JobQueueAdapter): void {
  const ledger = c.get(RG_LIMIT_LEDGER);
  if (!projectionHeartbeatArmed(ledger.remote)) {
    return;
  }
  void ledger
    .heartbeat()
    .catch((err) => complianceLogger.error({ err }, 'compliance: limits boot heartbeat failed'));
  void jobQueue
    .schedule(
      RG_LIMITS_HEARTBEAT_QUEUE,
      'compliance-ledger-heartbeat',
      {},
      { everyMs: projectionHeartbeatEveryMs() },
    )
    .catch((err) =>
      complianceLogger.error({ err }, 'compliance: limits heartbeat schedule failed'),
    );
}
