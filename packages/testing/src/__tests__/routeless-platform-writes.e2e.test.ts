import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { loadExtensions } from '@openora/core/server';
import { JOB_QUEUE, queue } from '@openora/core/contracts';
import {
  bootE2e,
  bootTestApp,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestApp,
} from '../index.js';

const MONEY_MANIFEST = [
  'wallet',
  'identity:no-routes',
  'compliance:no-routes',
  'audit:no-routes',
  'player-management:no-routes',
  'mail:no-routes',
  'iam:no-routes',
  'exchange-rate:no-routes',
  'tag:no-routes',
  'chat:no-routes',
  'gaming:no-routes',
].join(',');

const RECONCILIATION_QUEUE = queue('wallet-reconciliation');
const LEDGER_INVARIANT_QUEUE = queue('wallet-ledger-invariant');
const POLL_MS = 100;
const POLL_TIMEOUT_MS = 30_000;

const PLAY_KIND = 'play_eligibility_drift';
const LIMITS_KIND = 'rg_limits_drift';
const PLAY_REPAIR_TOPIC = 'identity.play_eligibility.repair_requested';
const LIMITS_REPAIR_TOPIC = 'compliance.rg_limits.repair_requested';

type PlayerName = 'untouched' | 'first' | 'second';

function writePlatformConfig(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'routeless-config-')), 'platform-config.json');
  writeFileSync(
    path,
    JSON.stringify({
      wallet: {
        reconciliation: {
          cron: '0 0 1 1 *',
          lookbackHours: 24,
          batchSize: 100,
          stuckAfterMinutes: 60,
          staleRunAfterMinutes: 30,
          alertThreshold: 100,
          outboxLagAlertMinutes: 60,
          deadLetterAlertThreshold: 1000,
        },
      },
    }),
  );
  return path;
}

function urlAs(url: string, applicationName: string): string {
  const named = new URL(url);
  named.searchParams.set('application_name', applicationName);
  return named.toString();
}

async function withEnv<T>(env: Record<string, string>, boot: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    return await boot();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function eventually(reached: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await reached())) {
    if (Date.now() >= deadline) {
      throw new Error(`condition not met within ${POLL_TIMEOUT_MS}ms`);
    }
    await delay(POLL_MS);
  }
}

describe('a money process that loads the platform modules without their routes', () => {
  let e2e: E2e;
  let admin: Pool;
  let configPath: string;
  let money: TestApp | undefined;
  let platform: TestApp | undefined;
  let players: Record<PlayerName, string>;

  const moneyProcess = (): TestApp => {
    if (!money) {
      throw new Error('the money process did not boot');
    }
    return money;
  };

  const writesBy = async (application: string) =>
    (
      await admin.query<{ tbl: string }>(
        'select tbl from write_probe where application = $1 order by id',
        [application],
      )
    ).rows.map((row) => row.tbl);

  async function runWalletJob(jobQueue: typeof RECONCILIATION_QUEUE): Promise<void> {
    const runId = randomUUID();
    await moneyProcess().container.get(JOB_QUEUE).enqueue(jobQueue, { runId });
    await eventually(async () => {
      const finished = await admin.query(
        "select 1 from wallet_job_run where run_id = $1 and status <> 'running'",
        [runId],
      );
      return finished.rowCount === 1;
    });
  }

  const reconcile = () => runWalletJob(RECONCILIATION_QUEUE);

  const repairRequests = async (topic: string, userId: string) =>
    (
      await admin.query("select 1 from event_outbox where topic = $1 and payload->'userIds' ? $2", [
        topic,
        userId,
      ])
    ).rowCount;

  const findingStatuses = async (kind: string, userId: string) =>
    (
      await admin.query<{ status: string }>(
        "select status from wallet_reconciliation_finding where kind = $1 and split_part(external_id, ':', 1) = $2",
        [kind, userId],
      )
    ).rows.map((row) => row.status);

  const projectedBan = async (userId: string) =>
    (
      await admin.query<{ banned: boolean }>(
        'select banned from ledger_play_eligibility where user_id = $1',
        [userId],
      )
    ).rows[0]?.banned;

  const projectedLimitRows = async (userId: string) =>
    (
      await admin.query<{ held: number }>(
        'select count(*)::int as held from ledger_user_limit where user_id = $1',
        [userId],
      )
    ).rows[0]?.held;

  const driftPlayEligibility = (userId: string) =>
    admin.query('update ledger_play_eligibility set banned = true where user_id = $1', [userId]);

  async function driftLimits(userId: string): Promise<void> {
    await admin.query(
      `insert into user_limit (user_id, type, amount, currency, period, updated_at)
       values ($1, 'deposit', '100', 'USD', 'daily', now())`,
      [userId],
    );
    await admin.query(
      `insert into rg_limit_version (user_id, version) values ($1, 2)
       on conflict (user_id) do update set version = 2`,
      [userId],
    );
    await admin.query(
      `insert into ledger_user_limit_version (user_id, version) values ($1, 2)
       on conflict (user_id) do update set version = 2`,
      [userId],
    );
  }

  const eligibilityInsertsBy = async (application: string) =>
    (
      await admin.query<{ user_id: string }>(
        'select user_id from eligibility_insert_probe where application = $1 order by id',
        [application],
      )
    ).rows.map((row) => row.user_id);

  const bootPlatform = () =>
    withEnv({ PLATFORM_CONFIG_PATH: configPath, JOB_WORKERS: 'none' }, async () =>
      bootTestApp({
        plugins: await loadExtensions(),
        databaseUrl: urlAs(e2e.db.url, 'platform'),
        sharedRedisUrl: moneyProcess().redisUrl,
      }),
    );

  async function installWriteProbe(): Promise<void> {
    await admin.query(
      `create table eligibility_insert_probe (
         id bigserial primary key,
         application text not null,
         user_id text not null
       )`,
    );
    await admin.query(
      `create function eligibility_insert_record() returns trigger language plpgsql as $$
       begin
         insert into eligibility_insert_probe (application, user_id)
         values (current_setting('application_name'), new.user_id);
         return null;
       end $$`,
    );
    await admin.query(
      `create trigger probe_eligibility_insert after insert on ledger_play_eligibility
       for each row execute function eligibility_insert_record()`,
    );
    await admin.query(
      `create table write_probe (
         id bigserial primary key,
         application text not null,
         tbl text not null,
         op text not null
       )`,
    );
    await admin.query(
      `create function write_probe_record() returns trigger language plpgsql as $$
       begin
         insert into write_probe (application, tbl, op)
         values (current_setting('application_name'), tg_table_name, tg_op);
         return null;
       end $$`,
    );
    for (const [name, event, table] of [
      ['probe_user_update', 'update', '"user"'],
      ['probe_limit_version_insert', 'insert', 'rg_limit_version'],
      ['probe_limit_version_update', 'update', 'rg_limit_version'],
    ]) {
      await admin.query(
        `create trigger ${name} after ${event} on ${table}
         for each statement execute function write_probe_record()`,
      );
    }
  }

  beforeAll(async () => {
    configPath = writePlatformConfig();
    e2e = await withEnv({ PLATFORM_CONFIG_PATH: configPath }, () => bootE2e());
    admin = new Pool({ connectionString: e2e.db.url });
    const register = async (name: PlayerName): Promise<string> =>
      (
        await registerAndMaterializePlayer(e2e.app, {
          email: `${uniqueUsername(name)}@example.test`,
        })
      ).userId;
    players = {
      untouched: await register('untouched'),
      first: await register('first'),
      second: await register('second'),
    };
    await e2e.app.close();
    await installWriteProbe();
    await admin.query('delete from ledger_play_eligibility where user_id = $1', [
      players.untouched,
    ]);
  }, 180_000);

  afterAll(async () => {
    await platform?.close();
    await money?.close();
    await admin?.end();
    await e2e?.db.dispose();
  });

  it('boots without reaching for what the mounted owner keeps', async () => {
    money = await withEnv(
      {
        PLATFORM_CONFIG_PATH: configPath,
        SERVICE_NAME: 'money',
        REALTIME_NAMESPACE: 'monolith',
        SERVICE_MANIFEST: MONEY_MANIFEST,
      },
      async () =>
        bootTestApp({
          plugins: await loadExtensions(),
          databaseUrl: urlAs(e2e.db.url, 'money'),
        }),
    );
    await runWalletJob(LEDGER_INVARIANT_QUEUE);
    platform = await bootPlatform();
    await eventually(async () => (await projectedBan(players.untouched)) !== undefined);

    expect(await eligibilityInsertsBy('platform')).toEqual([players.untouched]);
    expect(await eligibilityInsertsBy('money')).toEqual([]);
    expect(await writesBy('money')).toEqual([]);

    await platform.close();
    platform = undefined;
    await admin.query("delete from write_probe where application = 'platform'");
    await admin.query('delete from ledger_play_eligibility where user_id = $1', [
      players.untouched,
    ]);
    await driftPlayEligibility(players.first);
    await driftLimits(players.first);
  });

  it('requests a repair from the owner instead of writing the owner tables', async () => {
    await reconcile();

    expect(await repairRequests(PLAY_REPAIR_TOPIC, players.first)).toBe(1);
    expect(await repairRequests(LIMITS_REPAIR_TOPIC, players.first)).toBe(1);
    expect(await writesBy('money')).toEqual([]);
  });

  it('keeps the finding open and the projection as it was until the owner acts', async () => {
    expect(await findingStatuses(PLAY_KIND, players.first)).toEqual(['open']);
    expect(await findingStatuses(LIMITS_KIND, players.first)).toEqual(['open']);
    expect(await projectedBan(players.first)).toBe(true);
    expect(await projectedLimitRows(players.first)).toBe(0);
  });

  it('requests the repair again on the next cycle without filing the finding again', async () => {
    await reconcile();

    expect(await repairRequests(PLAY_REPAIR_TOPIC, players.first)).toBe(2);
    expect(await repairRequests(LIMITS_REPAIR_TOPIC, players.first)).toBe(2);
    expect(await findingStatuses(PLAY_KIND, players.first)).toEqual(['open']);
    expect(await findingStatuses(LIMITS_KIND, players.first)).toEqual(['open']);
    expect(await writesBy('money')).toEqual([]);
  });

  it('closes the findings on the cycle after the mounted owner has repaired', async () => {
    await admin.query('delete from ledger_play_eligibility where user_id = $1', [
      players.untouched,
    ]);
    platform = await bootPlatform();

    await eventually(async () => (await projectedBan(players.untouched)) !== undefined);
    await eventually(async () => (await projectedBan(players.first)) === false);
    await eventually(async () => (await projectedLimitRows(players.first)) === 1);
    expect(await writesBy('platform')).toContain('rg_limit_version');

    await reconcile();

    expect(await findingStatuses(PLAY_KIND, players.first)).toEqual(['resolved']);
    expect(await findingStatuses(LIMITS_KIND, players.first)).toEqual(['resolved']);
  });

  it('has the mounted owner repair a drift met while it runs, however often it is requested', async () => {
    await driftPlayEligibility(players.second);
    await driftLimits(players.second);
    await reconcile();
    await reconcile();

    await eventually(async () => (await projectedBan(players.second)) === false);
    await eventually(async () => (await projectedLimitRows(players.second)) === 1);
    await reconcile();

    const statuses = [
      ...(await findingStatuses(PLAY_KIND, players.second)),
      ...(await findingStatuses(LIMITS_KIND, players.second)),
    ];
    expect(statuses).toHaveLength(2);
    expect(statuses.every((status) => status === 'resolved')).toBe(true);
    expect(await writesBy('money')).toEqual([]);
  }, 120_000);
});
