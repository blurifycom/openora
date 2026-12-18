import { bootTestApp, type BootTestAppConfig, type TestApp } from './app.js';
import { setupTestDb, type TestDb } from './db.js';

export type EnvVars = Record<string, string | undefined>;

export async function withEnv<T>(vars: EnvVars, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  const apply = (values: EnvVars) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
  apply(vars);
  try {
    return await run();
  } finally {
    apply(previous);
  }
}

export type BootSlot = { app?: TestApp; db?: TestDb };

export type BootSlots = {
  track: (slot?: BootSlot) => BootSlot;
  boot: (
    env: EnvVars,
    config: Omit<BootTestAppConfig, 'databaseUrl'>,
    db?: TestDb,
  ) => Promise<TestApp>;
  closeAll: () => Promise<void>;
};

export function bootSlots(): BootSlots {
  const opened: BootSlot[] = [];
  const track = (slot: BootSlot = {}) => {
    opened.push(slot);
    return slot;
  };
  return {
    track,
    async boot(env, config, db) {
      const slot = track();
      const database = db ?? (await setupTestDb());
      slot.db = database;
      slot.app = await withEnv(env, () => bootTestApp({ ...config, databaseUrl: database.url }));
      return slot.app;
    },
    async closeAll() {
      const slots = opened.splice(0);
      for (const { app } of slots) {
        await app?.close();
      }
      for (const db of new Set(slots.map(({ db }) => db))) {
        await db?.dispose();
      }
    },
  };
}
