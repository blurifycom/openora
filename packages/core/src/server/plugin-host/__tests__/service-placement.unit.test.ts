import { describe, expect, it } from 'vitest';
import type { TokenCatalog } from '@openora/core/contracts';
import type { Plugin } from '../define-plugin.js';
import type { PluginEntry } from '../load-plugins.js';
import {
  assertServiceComplete,
  defineServices,
  placementDrift,
  selectServiceEntries,
  type HostControl,
} from '../service-placement.js';

const REQUIRED = Symbol('REQUIRED');
const CONTROL = Symbol('CONTROL');
const OPTIONAL = Symbol('OPTIONAL');
const HOST = Symbol('HOST');
type Catalog = TokenCatalog & {
  REQUIRED: typeof REQUIRED;
  CONTROL: typeof CONTROL;
  OPTIONAL: typeof OPTIONAL;
  HOST: typeof HOST;
};
type Port = Catalog[keyof Catalog];

const entry = (id: string, over: Partial<PluginEntry> = {}): PluginEntry => ({
  id,
  path: `/plugins/${id}.js`,
  ...over,
});

const module = (id: string, over: Partial<Plugin<Catalog>> = {}): Plugin<Catalog> => ({
  id,
  register: () => undefined,
  ...over,
});

const binder = (id: string, ...ports: Port[]): Plugin<Catalog> =>
  module(id, {
    register: (ctx) => {
      for (const port of ports) {
        ctx.provide(port, () => ({}));
      }
    },
  });

type Scenario = {
  plugins: Plugin<Catalog>[];
  home: string[];
  infra?: string[];
  bound?: Port[];
  hostControls?: HostControl<Catalog>[];
};

function selection({ plugins, home, infra = [], bound = [], hostControls = [] }: Scenario) {
  const entries = plugins.map((p) => entry(p.id, infra.includes(p.id) ? { kind: 'infra' } : {}));
  const byId = new Map(plugins.map((p) => [p.id, p]));
  const services = defineServices(entries, {
    services: ['here', 'elsewhere'],
    placement: Object.fromEntries<'here' | 'elsewhere'>(
      entries
        .filter((e) => e.kind !== 'infra')
        .map((e) => [e.id, home.includes(e.id) ? 'here' : 'elsewhere']),
    ),
  });
  return {
    entries,
    service: services.select('here'),
    readPlugin: async ({ id }: PluginEntry) => {
      const plugin = byId.get(id);
      if (!plugin) {
        throw new Error(`no fixture plugin ${id}`);
      }
      return plugin;
    },
    hostControls,
    isBound: (port: Port) => bound.includes(port),
  };
}

const loaded = async (scenario: Scenario) =>
  (await selectServiceEntries(selection(scenario))).map((e) =>
    e.noRoutes ? `${e.id} (routeless)` : e.id,
  );

describe('selectServiceEntries', () => {
  it('loads the home modules with routes and leaves the rest out', async () => {
    expect(
      await loaded({ plugins: [module('wallet'), module('casino')], home: ['wallet'] }),
    ).toEqual(['wallet']);
  });

  it('loads every infra overlay with routes', async () => {
    expect(
      await loaded({
        plugins: [module('wallet'), module('broker'), module('casino')],
        home: ['wallet'],
        infra: ['broker'],
      }),
    ).toEqual(['wallet', 'broker']);
  });

  it('loads a dependency of a home module, and its own dependency, without routes', async () => {
    expect(
      await loaded({
        plugins: [
          module('audit'),
          module('identity', { dependsOn: ['audit'] }),
          module('wallet', { dependsOn: ['identity'] }),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['audit (routeless)', 'identity (routeless)', 'wallet']);
  });

  it('loads the module that binds a required port without routes', async () => {
    expect(
      await loaded({
        plugins: [module('wallet', { requiresPorts: [REQUIRED] }), binder('compliance', REQUIRED)],
        home: ['wallet'],
      }),
    ).toEqual(['wallet', 'compliance (routeless)']);
  });

  it('loads the last binder of a port when several bind it', async () => {
    expect(
      await loaded({
        plugins: [
          module('wallet', { requiresPorts: [REQUIRED] }),
          binder('first', REQUIRED),
          binder('second', REQUIRED),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['wallet', 'second (routeless)']);
  });

  it('loads the module a control port names, not the last binder', async () => {
    expect(
      await loaded({
        plugins: [
          module('wallet', {
            controlPorts: [{ port: CONTROL, without: 'unchecked', boundBy: 'named' }],
          }),
          binder('named', CONTROL),
          binder('later', CONTROL),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['wallet', 'named (routeless)']);
  });

  it('loads the binder of an optional port', async () => {
    expect(
      await loaded({
        plugins: [
          module('wallet', { optionalPorts: [{ port: OPTIONAL, without: 'no extras' }] }),
          binder('extras', OPTIONAL),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['wallet', 'extras (routeless)']);
  });

  it('skips a routes-only control of a module loaded without routes', async () => {
    const identity = module('identity', {
      controlPorts: [
        { port: CONTROL, without: 'no projection', boundBy: 'wallet', routesOnly: true },
      ],
    });
    const plugins = [
      identity,
      module('chat', { dependsOn: ['identity'] }),
      binder('wallet', CONTROL),
    ];
    expect(await loaded({ plugins, home: ['chat'] })).toEqual(['identity (routeless)', 'chat']);
    expect(await loaded({ plugins, home: ['identity'] })).toEqual([
      'identity',
      'wallet (routeless)',
    ]);
  });

  it('loads the binder of a host control', async () => {
    expect(
      await loaded({
        plugins: [module('wallet'), binder('iam', HOST)],
        home: ['wallet'],
        hostControls: [
          { owner: 'AdminGuard', port: HOST, without: 'static roles', boundBy: 'iam' },
        ],
      }),
    ).toEqual(['wallet', 'iam (routeless)']);
  });

  it('loads no binder for a port the process already binds', async () => {
    expect(
      await loaded({
        plugins: [module('wallet', { requiresPorts: [REQUIRED] }), binder('compliance', REQUIRED)],
        home: ['wallet'],
        bound: [REQUIRED],
      }),
    ).toEqual(['wallet']);
  });

  it('loads no binder for a port a home module binds', async () => {
    expect(
      await loaded({
        plugins: [
          module('wallet', { requiresPorts: [REQUIRED] }),
          binder('compliance', REQUIRED),
          binder('local', REQUIRED),
        ],
        home: ['wallet', 'compliance'],
      }),
    ).toEqual(['wallet', 'compliance']);
  });

  it('refuses a dependency the plugin list does not have and names who needs it', async () => {
    await expect(
      loaded({ plugins: [module('wallet', { dependsOn: ['ghost'] })], home: ['wallet'] }),
    ).rejects.toThrow(/Service "here" needs modules[\s\S]*ghost \(required by wallet\)/);
  });
});

describe('assertServiceComplete', () => {
  const complete = async (scenario: Scenario) => {
    const sel = selection(scenario);
    await assertServiceComplete({ ...sel, loaded: await selectServiceEntries(sel) });
  };

  it('refuses a required port that no module in the plugin list binds', async () => {
    await expect(
      complete({ plugins: [module('wallet', { requiresPorts: [REQUIRED] })], home: ['wallet'] }),
    ).rejects.toThrow(/wallet requires REQUIRED, which no module in the plugin list binds/);
  });

  it('boots a required port the process binds', async () => {
    await expect(
      complete({
        plugins: [module('wallet', { requiresPorts: [REQUIRED] })],
        home: ['wallet'],
        bound: [REQUIRED],
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses a control whose named binder loaded but left it unbound', async () => {
    await expect(
      complete({
        plugins: [
          module('wallet', {
            controlPorts: [{ port: CONTROL, without: 'unchecked', boundBy: 'named' }],
          }),
          module('named'),
        ],
        home: ['wallet'],
      }),
    ).rejects.toThrow(/wallet runs without CONTROL \(bound by named\): unchecked/);
  });

  it('boots a control without a binder in the plugin list', async () => {
    await expect(
      complete({
        plugins: [module('wallet', { controlPorts: [{ port: CONTROL, without: 'unchecked' }] })],
        home: ['wallet'],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('defineServices', () => {
  const entries = [entry('wallet'), entry('chat'), entry('broker', { kind: 'infra' })];

  it('selects a declared service with the home of every placed module', () => {
    const services = defineServices(entries, {
      services: ['money', 'main'],
      placement: { wallet: 'money', chat: 'main' },
    });
    const money = services.select('money');
    expect(money.name).toBe('money');
    expect([...money.home]).toEqual([
      ['wallet', 'money'],
      ['chat', 'main'],
    ]);
    expect(services.parse(' main ').name).toBe('main');
  });

  it.each([[undefined], [''], ['ledger'], ['Money']])('refuses to parse %j', (raw) => {
    const services = defineServices(entries, {
      services: ['money', 'main'],
      placement: { wallet: 'money', chat: 'main' },
    });
    expect(() => services.parse(raw)).toThrow(/Declared services: money, main/);
  });

  it('refuses a service declared twice', () => {
    expect(() =>
      defineServices(entries, {
        services: ['money', 'money'],
        placement: { wallet: 'money', chat: 'money' },
      }),
    ).toThrow(/more than once: money/);
  });

  it('refuses a placement on an undeclared service', () => {
    const placement: Record<string, 'money'> = { wallet: 'money', chat: 'money' };
    Object.assign(placement, { chat: 'ledger' });
    expect(() => defineServices(entries, { services: ['money'], placement })).toThrow(
      /chat on "ledger", which is not a declared service/,
    );
  });

  it('refuses a placement for an infra overlay or an unknown id', () => {
    const placement: Record<string, 'money'> = { wallet: 'money', chat: 'money' };
    Object.assign(placement, { broker: 'money', ghost: 'money' });
    expect(() => defineServices(entries, { services: ['money'], placement })).toThrow(
      /places broker, ghost, which the extension list has no module for/,
    );
  });
});

describe('placementDrift', () => {
  it('names the unplaced domain modules and the placed ids missing from the list', () => {
    const services = defineServices([entry('wallet'), entry('chat')], {
      services: ['money'],
      placement: { wallet: 'money', chat: 'money' },
    });
    expect(
      placementDrift(
        [entry('wallet'), entry('bonus'), entry('broker', { kind: 'infra' })],
        services.select('money'),
      ),
    ).toEqual({ unplaced: ['bonus'], unregistered: ['chat'] });
  });
});
