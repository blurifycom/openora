import {
  createCell,
  JOB_QUEUE,
  PLAY_ELIGIBILITY_PROJECTION,
  queue,
  type PlayEligibilityProjectionPort,
  type PlayEligibilitySourcePort,
} from '@openora/core/contracts';
import {
  optionalPort,
  DRIZZLE,
  EVENT_BUS,
  projectionHeartbeatArmed,
  projectionHeartbeatEveryMs,
  retryUntilDone,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import * as z from 'zod';
import { backfillPlayEligibility } from '../service/eligibility/backfill-play-eligibility.js';
import {
  playEligibilityOf,
  playEligibilityPage,
} from '../service/eligibility/play-eligibility-page.js';
import { createPlayEligibilityPublisher } from '../service/eligibility/play-eligibility-publisher.js';
import { republishPlayEligibility } from '../service/eligibility/republish-play-eligibility.js';
import { requestPlayEligibilityRepair } from '../service/eligibility/request-play-eligibility-repair.js';
import { identityLogger } from '../service/shared/identity-logger.js';
import { type IdentityContainer } from './shared.js';

type IdentityPluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

const PLAY_ELIGIBILITY_HEARTBEAT_QUEUE = queue('identity-ledger-heartbeat');

export function makePlayEligibilityPublisher(c: IdentityContainer) {
  return createPlayEligibilityPublisher({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    projection: () => optionalPort(c, PLAY_ELIGIBILITY_PROJECTION),
  });
}

function backfillPlayEligibilityAtBoot(c: IdentityContainer) {
  if (!c.has(PLAY_ELIGIBILITY_PROJECTION)) {
    return;
  }
  const projection = c.get(PLAY_ELIGIBILITY_PROJECTION);
  const db = c.get(DRIZZLE).db;
  const abort = new AbortController();
  c.onDispose(() => abort.abort());
  void retryUntilDone(() => backfillPlayEligibility(db, projection, { signal: abort.signal }), {
    signal: abort.signal,
    onFailure: (err, retryInMs) =>
      identityLogger.error(
        { err, retryInMs },
        'identity: play eligibility boot backfill failed, retrying',
      ),
  }).then((written) => {
    if (written) {
      identityLogger.info(
        { written },
        'identity: play eligibility backfilled into the ledger at boot',
      );
    }
  });
}

function startHeartbeat(c: IdentityContainer, projection: PlayEligibilityProjectionPort) {
  void projection
    .heartbeat()
    .catch((err) => identityLogger.error({ err }, 'identity: eligibility boot heartbeat failed'));
  void c
    .get(JOB_QUEUE)
    .schedule(
      PLAY_ELIGIBILITY_HEARTBEAT_QUEUE,
      'identity-ledger-heartbeat',
      {},
      { everyMs: projectionHeartbeatEveryMs() },
    )
    .catch((err) =>
      identityLogger.error({ err }, 'identity: eligibility heartbeat schedule failed'),
    );
}

export function wirePlayEligibility(ctx: IdentityPluginContext) {
  const heartbeat = createCell<(() => Promise<void>) | null>(null);
  const owner = createCell<((userIds: readonly string[]) => Promise<string[]>) | null>(null);

  ctx.jobs.worker({
    queue: PLAY_ELIGIBILITY_HEARTBEAT_QUEUE,
    schema: z.object({}),
    handler: async () => {
      const beat = heartbeat.get();
      if (!beat) {
        throw new Error('identity: the eligibility heartbeat ran before its router was built');
      }
      await beat();
    },
  });

  ctx.events.on('identity.play_eligibility.repair_requested', async ({ userIds }) => {
    const repairOwned = owner.get();
    if (!repairOwned) {
      throw new Error('identity: a play eligibility repair arrived before its router was built');
    }
    const failed = await repairOwned(userIds);
    if (failed.length > 0) {
      identityLogger.error(
        { failed: failed.length, requested: userIds.length },
        'identity: play eligibility repair left players unpublished until reconciliation requests it again',
      );
    }
  });

  return {
    source: (c: IdentityContainer): PlayEligibilitySourcePort => ({
      page: (after, limit) => playEligibilityPage(c.get(DRIZZLE).db, after, limit),
      snapshots: (userIds) => playEligibilityOf(c.get(DRIZZLE).db, userIds),
      repair: (userIds) =>
        owner.get()?.(userIds) ??
        requestPlayEligibilityRepair(c.get(DRIZZLE).db, c.get(EVENT_BUS), userIds),
    }),
    mount(c: IdentityContainer) {
      owner.set((userIds) => republishPlayEligibility(makePlayEligibilityPublisher(c), userIds));
      backfillPlayEligibilityAtBoot(c);
      const projection = optionalPort(c, PLAY_ELIGIBILITY_PROJECTION);
      if (!projection) {
        return;
      }
      heartbeat.set(() => projection.heartbeat());
      if (projectionHeartbeatArmed(projection.remote)) {
        startHeartbeat(c, projection);
      }
    },
  };
}
