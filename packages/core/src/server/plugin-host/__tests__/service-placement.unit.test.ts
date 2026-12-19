import { describe, expect, it } from 'vitest';
import { WALLET_COMMANDS, type TokenCatalog } from '@openora/core/contracts';
import type { Plugin } from '../define-plugin.js';
import type { PluginEntry } from '../load-plugins.js';
import { RemoteDomainSelfRefusal, type RemoteDomain } from '../remote-modules.js';
import {
  assertServiceComplete,
  createServiceDefinition,
  defineExtensions,
  defineServices,
  placementDrift,
  selectServiceEntries,
  type HostControl,
} from '../service-placement.js';

const REQUIRED = Symbol('REQUIRED');
const CONTROL = Symbol('CONTROL');
const OPTIONAL = Symbol('OPTIONAL');
const HOST = Symbol('HOST');
const PAYMENT = Symbol('PAYMENT');
type Catalog = TokenCatalog & {
  PAYMENT: typeof PAYMENT;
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

const binds =
  (...ports: Port[]): Plugin<Catalog>['register'] =>
  (ctx) => {
    for (const port of ports) {
      ctx.provide(port, () => ({}));
    }
  };

const binder = (id: string, ...ports: Port[]): Plugin<Catalog> =>
  module(id, { register: binds(...ports) });

type Scenario = {
  plugins: Plugin<Catalog>[];
  home: string[];
  infra?: string[];
  bound?: Port[];
  hostControls?: HostControl<Catalog>[];
  remote?: RemoteDomain[];
  env?: Record<string, string>;
};

const REMOTE_MODULES = ['money-remote', 'chat-remote'];

function selection({
  plugins,
  home,
  infra = [],
  bound = [],
  hostControls = [],
  remote = [],
  env = {},
}: Scenario) {
  const entries = plugins.map((p) => entry(p.id, infra.includes(p.id) ? { kind: 'infra' } : {}));
  const byId = new Map(plugins.map((p) => [p.id, p]));
  const services = createServiceDefinition(entries, {
    services: ['here', 'elsewhere'],
    placement: Object.fromEntries(
      entries
        .filter((e) => e.kind !== 'infra' && !REMOTE_MODULES.includes(e.id))
        .map((e) => [e.id, home.includes(e.id) ? 'here' : 'elsewhere']),
    ),
    remote,
  });
  return {
    entries,
    env,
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

const assertComplete = async (sel: ReturnType<typeof selection>) => {
  const plan = await selectServiceEntries(sel);
  return assertServiceComplete(
    plan,
    plan.order.filter((id) => plan.entries.some((e) => e.id === id)),
  );
};

const loaded = async (scenario: Scenario) =>
  (await selectServiceEntries(selection(scenario))).entries.map((e) =>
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

  it('loads the module a control port names and the later binder the monolith resolves', async () => {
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
    ).toEqual(['wallet', 'named (routeless)', 'later (routeless)']);
  });

  it('loads no binder for an optional port', async () => {
    expect(
      await loaded({
        plugins: [
          module('wallet', { optionalPorts: [{ port: OPTIONAL, without: 'no extras' }] }),
          binder('extras', OPTIONAL),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['wallet']);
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

  it('loads the later binder of a port a home module binds, as the monolith resolves it', async () => {
    expect(
      await loaded({
        plugins: [
          module('wallet', { requiresPorts: [REQUIRED] }),
          binder('compliance', REQUIRED),
          binder('local', REQUIRED),
        ],
        home: ['wallet', 'compliance'],
      }),
    ).toEqual(['wallet', 'compliance', 'local (routeless)']);
  });

  it('loads an overlay homed elsewhere that rebinds a port of a home module, routeless', async () => {
    expect(
      await loaded({
        plugins: [
          binder('wallet', PAYMENT),
          module('payments', { dependsOn: ['wallet'], register: binds(PAYMENT) }),
          module('casino'),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['wallet', 'payments (routeless)']);
  });

  it('loads the binder the monolith registers last, not the last one listed', async () => {
    expect(
      await loaded({
        plugins: [
          module('payments', { dependsOn: ['wallet'], register: binds(PAYMENT) }),
          binder('wallet', PAYMENT),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['payments (routeless)', 'wallet']);
  });

  it('follows a pulled-in overlay to the last binders of the ports it binds', async () => {
    expect(
      await loaded({
        plugins: [
          binder('wallet', PAYMENT),
          module('payments', { dependsOn: ['wallet'], register: binds(PAYMENT, REQUIRED) }),
          binder('screening', REQUIRED),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['wallet', 'payments (routeless)', 'screening (routeless)']);
  });

  it('follows a binder the resolved-binder pass pulls in to the binders of its own ports', async () => {
    expect(
      await loaded({
        plugins: [
          binder('x', REQUIRED),
          binder('wallet', PAYMENT),
          module('payments', { dependsOn: ['wallet'], register: binds(PAYMENT, REQUIRED) }),
          binder('screening', REQUIRED),
        ],
        home: ['wallet'],
      }),
    ).toEqual(['wallet', 'payments (routeless)', 'screening (routeless)']);
  });

  it('refuses a dependency the plugin list does not have and names who needs it', async () => {
    await expect(
      loaded({ plugins: [module('wallet', { dependsOn: ['ghost'] })], home: ['wallet'] }),
    ).rejects.toThrow(/Service "here" needs modules[\s\S]*ghost \(required by wallet\)/);
  });
});

describe('assertServiceComplete', () => {
  const complete = async (scenario: Scenario) => {
    await assertComplete(selection(scenario));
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

  it('names the failed registrations when no module binds a control', async () => {
    await expect(
      complete({
        plugins: [
          module('wallet', { controlPorts: [{ port: CONTROL, without: 'unchecked' }] }),
          module('broken', {
            register: () => {
              throw new Error('broken needs a secret');
            },
          }),
        ],
        home: ['wallet'],
      }),
    ).rejects.toThrow(
      /wallet runs without CONTROL, and a module that failed to register may bind it: unchecked[\s\S]*failed to register[\s\S]*broken: broken needs a secret/,
    );
  });

  it('boots an overlay homed elsewhere that rebinds a port of a home module', async () => {
    await expect(
      complete({
        plugins: [
          binder('wallet', PAYMENT),
          module('payments', { dependsOn: ['wallet'], register: binds(PAYMENT) }),
        ],
        home: ['wallet'],
      }),
    ).resolves.toBeUndefined();
  });

  it('boots a binder the resolved-binder pass pulls in with the binders of its own ports', async () => {
    await expect(
      complete({
        plugins: [
          binder('x', REQUIRED),
          binder('wallet', PAYMENT),
          module('payments', { dependsOn: ['wallet'], register: binds(PAYMENT, REQUIRED) }),
          binder('screening', REQUIRED),
        ],
        home: ['wallet'],
      }),
    ).resolves.toBeUndefined();
  });

  describe('with two binders of a port whose order a module homed elsewhere decides', () => {
    const plugins = [module('y', { dependsOn: ['z'] }), binder('w', PAYMENT), binder('z', PAYMENT)];

    it('plans the install order the monolith registers in', async () => {
      const plan = await selectServiceEntries(selection({ plugins, home: ['w', 'z'] }));
      expect(plan.order).toEqual(['z', 'y', 'w']);
      expect(plan.resolvedBinders.get(PAYMENT)).toBe('w');
    });

    it('boots a service that registered its modules in the install order', async () => {
      await expect(
        assertComplete(selection({ plugins, home: ['w', 'z'] })),
      ).resolves.toBeUndefined();
    });

    it('refuses a service that registered its modules out of the install order', async () => {
      const plan = await selectServiceEntries(selection({ plugins, home: ['w', 'z'] }));
      await expect(assertServiceComplete(plan, ['w', 'z'])).rejects.toThrow(
        /PAYMENT resolves to z here, but the install resolves it to w/,
      );
    });
  });

  it('boots a control without a binder in the plugin list', async () => {
    await expect(
      complete({
        plugins: [module('wallet', { controlPorts: [{ port: CONTROL, without: 'unchecked' }] })],
        home: ['wallet'],
      }),
    ).resolves.toBeUndefined();
  });

  it('boots a control without a binder when a module homed elsewhere declares its ports and lacks its config', async () => {
    await expect(
      complete({
        plugins: [
          module('wallet', { controlPorts: [{ port: CONTROL, without: 'unchecked' }] }),
          module('kyc-vendor', {
            bindsPorts: [PAYMENT],
            register: () => {
              throw new Error('KYC_VENDOR_KEY is not set');
            },
          }),
        ],
        home: ['wallet'],
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses a module homed elsewhere that registers a port its bindsPorts leaves out', async () => {
    await expect(
      complete({
        plugins: [
          module('wallet', { controlPorts: [{ port: CONTROL, without: 'unchecked' }] }),
          module('kyc-vendor', { bindsPorts: [PAYMENT], register: binds(PAYMENT, CONTROL) }),
        ],
        home: ['wallet'],
      }),
    ).rejects.toThrow(/Plugin "kyc-vendor" binds CONTROL, which its `bindsPorts` does not declare/);
  });

  it('places the ports a module homed elsewhere registers, not the wider set it declares', async () => {
    const plan = await selectServiceEntries(
      selection({
        plugins: [
          binder('wallet', PAYMENT),
          module('kyc-vendor', { bindsPorts: [PAYMENT, OPTIONAL], register: binds(OPTIONAL) }),
        ],
        home: ['wallet'],
      }),
    );
    expect(plan.binders.get(PAYMENT)).toEqual(['wallet']);
    expect(plan.binders.get(OPTIONAL)).toEqual(['kyc-vendor']);
  });

  it('refuses a control while a home module that declares its ports failed to register', async () => {
    await expect(
      complete({
        plugins: [
          module('wallet', { controlPorts: [{ port: CONTROL, without: 'unchecked' }] }),
          module('kyc-vendor', {
            bindsPorts: [PAYMENT],
            register: () => {
              throw new Error('KYC_VENDOR_KEY is not set');
            },
          }),
        ],
        home: ['wallet', 'kyc-vendor'],
      }),
    ).rejects.toThrow(
      /wallet runs without CONTROL, and a module that failed to register may bind it[\s\S]*kyc-vendor: KYC_VENDOR_KEY is not set/,
    );
  });
});

describe('selectServiceEntries with a domain reached remotely', () => {
  const moneyInstall = (over: Partial<Scenario> = {}): Scenario => ({
    plugins: [
      module('identity'),
      binder('wallet', REQUIRED),
      module('promo', { dependsOn: ['wallet'] }),
      module('profile', { requiresPorts: [REQUIRED] }),
      binder('money-remote', REQUIRED),
    ],
    home: ['identity', 'profile'],
    remote: ['money'],
    env: { MONEY_SERVICE_URL: 'http://money.internal' },
    ...over,
  });

  it('loads the remote module routeless and none of the money modules', async () => {
    expect(await loaded(moneyInstall())).toEqual([
      'identity',
      'profile',
      'money-remote (routeless)',
    ]);
  });

  it('refuses a service that reaches the domain remotely without its URL', async () => {
    await expect(loaded(moneyInstall({ env: {} }))).rejects.toThrow(
      /Service "here" reaches money remotely, but MONEY_SERVICE_URL is not set: set MONEY_SERVICE_URL to the "elsewhere" service/,
    );
  });

  it('refuses a service that reaches chat remotely without its URL', async () => {
    await expect(
      loaded({
        plugins: [module('wallet'), module('chat'), module('chat-remote')],
        home: ['wallet'],
        remote: ['chat'],
      }),
    ).rejects.toThrow(
      /Service "here" reaches chat remotely, but CHAT_SERVICE_URL is not set: set CHAT_SERVICE_URL to the "elsewhere" service/,
    );
  });

  it('refuses the home service of the domain with its URL set', async () => {
    await expect(loaded(moneyInstall({ home: ['wallet', 'promo'] }))).rejects.toThrow(
      /Service "here" is home to the money modules, but MONEY_SERVICE_URL is set/,
    );
  });

  it('loads the home service of the domain without the remote module', async () => {
    expect(await loaded(moneyInstall({ home: ['wallet', 'promo'], env: {} }))).toEqual([
      'wallet',
      'promo',
    ]);
  });

  it('refuses a URL for a domain the services do not reach remotely', async () => {
    await expect(loaded(moneyInstall({ remote: [] }))).rejects.toThrow(
      /MONEY_SERVICE_URL is set, but defineServices does not reach money remotely/,
    );
  });

  it('derives the local modules routeless when the domain is not reached remotely', async () => {
    expect(await loaded(moneyInstall({ remote: [], env: {} }))).toEqual([
      'identity',
      'wallet (routeless)',
      'profile',
    ]);
  });

  it('refuses a home module that depends on a module reached remotely', async () => {
    await expect(loaded(moneyInstall({ home: ['identity', 'profile', 'promo'] }))).rejects.toThrow(
      /home to promo, which depends on the money modules it reaches remotely/,
    );
  });

  it('refuses a control whose only binder depends on a module reached remotely', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        ...install.plugins,
        module('tag', { controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened' }] }),
        module('screener', {
          dependsOn: ['wallet'],
          register: (ctx) => {
            ctx.provide(CONTROL, () => ({}));
          },
        }),
      ],
      home: [...install.home, 'tag'],
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /tag runs without CONTROL \(bound by screener, which is not loaded because it depends on the money modules this service reaches remotely\): withdrawals unscreened/,
    );
  });

  it('refuses a control when a module dropped for a remote domain without declared ports failed to register', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        ...install.plugins,
        module('tag', { controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened' }] }),
        module('screener', {
          dependsOn: ['wallet'],
          register: () => {
            throw new Error('screener needs a secret');
          },
        }),
      ],
      home: [...install.home, 'tag'],
      bound: [REQUIRED],
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /tag runs without CONTROL, and a module that failed to register may bind it: withdrawals unscreened[\s\S]*failed to register[\s\S]*screener: screener needs a secret/,
    );
  });

  it('boots a routes-only control without a binder when a dropped module that declares its ports lacks its config', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        ...install.plugins,
        module('tag', {
          controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened', routesOnly: true }],
        }),
        module('custody-vendor', {
          dependsOn: ['wallet'],
          bindsPorts: [PAYMENT],
          register: () => {
            throw new Error('CUSTODY_VENDOR_KEY is not set');
          },
        }),
      ],
      home: [...install.home, 'tag'],
      bound: [REQUIRED],
    });
    await expect(assertComplete(sel)).resolves.toBeUndefined();
  });

  it('refuses a control a dropped module declares without registering it', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        ...install.plugins,
        module('tag', { controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened' }] }),
        module('screener', {
          dependsOn: ['wallet'],
          bindsPorts: [CONTROL],
          register: () => {
            throw new Error('SCREENER_KEY is not set');
          },
        }),
      ],
      home: [...install.home, 'tag'],
      bound: [REQUIRED],
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /tag runs without CONTROL \(bound by screener, which is not loaded because it depends on the money modules this service reaches remotely\): withdrawals unscreened/,
    );
  });

  it('boots a control without a binder when only chat refused its own remote URL', async () => {
    const sel = selection({
      plugins: [
        module('identity'),
        module('chat', {
          register: () => {
            throw new RemoteDomainSelfRefusal(
              'CHAT_SERVICE_URL is set, but this process loads chat',
            );
          },
        }),
        binder('chat-remote', REQUIRED),
        module('tag', { controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened' }] }),
      ],
      home: ['identity', 'tag'],
      remote: ['chat'],
      env: { CHAT_SERVICE_URL: 'http://chat.internal' },
    });
    await expect(assertComplete(sel)).resolves.toBeUndefined();
  });

  it('refuses a control without a binder when a domain module reached remotely failed on its config', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        ...install.plugins.filter((p) => p.id !== 'wallet'),
        module('wallet', {
          register: () => {
            throw new Error('WALLET_SIGNING_KEY is not set');
          },
        }),
        module('tag', { controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened' }] }),
      ],
      home: [...install.home, 'tag'],
      bound: [REQUIRED],
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /tag runs without CONTROL, and a module that failed to register may bind it: withdrawals unscreened[\s\S]*wallet: WALLET_SIGNING_KEY is not set/,
    );
  });

  it('refuses a control whose named binder depends on a module reached remotely', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        ...install.plugins,
        module('tag', {
          controlPorts: [{ port: CONTROL, without: 'unchecked', boundBy: 'promo' }],
        }),
      ],
      home: [...install.home, 'tag'],
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /tag runs without CONTROL \(bound by promo, which is not loaded because it depends on the money modules/,
    );
  });

  it('refuses a port a loaded module binds whose last binder depends on a module reached remotely', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        binder('identity', PAYMENT),
        ...install.plugins.filter((p) => p.id !== 'identity' && p.id !== 'promo'),
        module('promo', { dependsOn: ['wallet'], register: binds(PAYMENT) }),
      ],
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /identity binds PAYMENT, but the install resolves it to promo, which is not loaded because it depends on the money modules this service reaches remotely/,
    );
  });

  it('boots a port a loaded module binds when the remote module replaces its dropped binder', async () => {
    const install = moneyInstall();
    const sel = selection({
      ...install,
      plugins: [
        binder('identity', REQUIRED),
        ...install.plugins.filter((p) => p.id !== 'identity'),
      ],
      bound: [REQUIRED],
    });
    await expect(assertComplete(sel)).resolves.toBeUndefined();
  });

  it('refuses an infra overlay that depends on a module reached remotely', async () => {
    const install = moneyInstall();
    await expect(
      loaded({
        ...install,
        plugins: [...install.plugins, module('ledger-mirror', { dependsOn: ['wallet'] })],
        infra: ['ledger-mirror'],
      }),
    ).rejects.toThrow(
      /loads the infra overlay ledger-mirror, which depends on the money modules it reaches remotely/,
    );
  });

  it('refuses a control when a dropped dependent, not the domain root, throws the self-refusal', async () => {
    const sel = selection({
      plugins: [
        module('identity'),
        module('chat'),
        module('chat-commands', {
          dependsOn: ['chat'],
          register: () => {
            throw new RemoteDomainSelfRefusal('CHAT_SERVICE_URL is set');
          },
        }),
        binder('chat-remote', REQUIRED),
        module('tag', { controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened' }] }),
      ],
      home: ['identity', 'tag'],
      remote: ['chat'],
      env: { CHAT_SERVICE_URL: 'http://chat.internal' },
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /tag runs without CONTROL, and a module that failed to register may bind it[\s\S]*chat-commands: CHAT_SERVICE_URL is set/,
    );
  });

  it('refuses a control when a loaded module throws the self-refusal', async () => {
    const sel = selection({
      plugins: [
        module('identity', {
          register: () => {
            throw new RemoteDomainSelfRefusal('IDENTITY refused');
          },
        }),
        module('tag', { controlPorts: [{ port: CONTROL, without: 'withdrawals unscreened' }] }),
      ],
      home: ['identity', 'tag'],
    });
    await expect(assertComplete(sel)).rejects.toThrow(
      /a module that failed to register may bind it[\s\S]*identity: IDENTITY refused/,
    );
  });

  it('refuses a loaded module that requires a port taking the caller transaction', async () => {
    const install = moneyInstall();
    await expect(
      loaded({
        ...install,
        plugins: [...install.plugins, module('cashier', { requiresPorts: [WALLET_COMMANDS] })],
        home: [...install.home, 'cashier'],
      }),
    ).rejects.toThrow(/MONEY_SERVICE_URL is set, but cashier requires WALLET_COMMANDS/);
  });
});

describe('defineServices', () => {
  const entries = defineExtensions([
    { id: 'wallet', path: '/plugins/wallet.js' },
    { id: 'chat', path: '/plugins/chat.js' },
    { id: 'broker', path: '/plugins/broker.js', kind: 'infra' },
    { id: 'money-remote', path: '/plugins/money-remote.js' },
  ]);

  it('selects a declared service with the home of every placed module', () => {
    const services = defineServices(entries, {
      services: ['money', 'main'],
      placement: { wallet: 'money', chat: 'main' },
      remote: ['money'],
    });
    const money = services.select('money');
    expect(money.name).toBe('money');
    expect([...money.home]).toEqual([
      ['wallet', 'money'],
      ['chat', 'main'],
    ]);
    expect([...money.remote]).toEqual([['money', 'money']]);
    expect(services.parse(' main ')?.name).toBe('main');
  });

  it('parses an unset value as no service, the monolith', () => {
    const services = defineServices(entries, {
      services: ['money', 'main'],
      placement: { wallet: 'money', chat: 'main' },
    });
    expect(services.parse(undefined)).toBeNull();
  });

  it.each([[''], ['  ']])('refuses to parse the blank value %j', (raw) => {
    const services = defineServices(entries, {
      services: ['money', 'main'],
      placement: { wallet: 'money', chat: 'main' },
    });
    expect(() => services.parse(raw)).toThrow(
      /service name is set but blank[\s\S]*Unset it to boot the monolith/,
    );
  });

  it.each([['ledger'], ['Money']])('refuses to parse %j', (raw) => {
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

  it.each([
    [{ wallet: 'money', chat: 'ledger' }, /chat on "ledger", which is not a declared service/],
    [
      { wallet: 'money', chat: 'money', broker: 'money', ghost: 'money' },
      /places broker, ghost, which the extension list has no module for/,
    ],
    [{ wallet: 'money' }, /gives no home service to chat/],
    [
      { wallet: 'money', chat: 'money', 'money-remote': 'money' },
      /places money-remote, a remote module/,
    ],
  ])('refuses the placement %j at runtime', (placement, refusal) => {
    expect(() => createServiceDefinition(entries, { services: ['money'], placement })).toThrow(
      refusal,
    );
  });

  it('refuses a remote domain whose remote module is not in the extension list', () => {
    expect(() =>
      createServiceDefinition(entries, {
        services: ['money'],
        placement: { wallet: 'money', chat: 'money' },
        remote: ['chat'],
      }),
    ).toThrow(/reaches chat remotely, but the extension list has no chat-remote/);
  });

  it.each([[[] as RemoteDomain[]], [['money'] as RemoteDomain[]]])(
    'refuses money modules placed on more than one service with remote %j',
    (remote) => {
      expect(() =>
        createServiceDefinition([...entries, entry('bonus')], {
          services: ['money', 'main'],
          placement: { wallet: 'money', bonus: 'main', chat: 'main' },
          remote,
        }),
      ).toThrow(
        /money modules \(wallet, bonus\) need one home service; they are placed on money, main/,
      );
    },
  );

  it('refuses a remote domain whose modules live on more than one service', () => {
    expect(() =>
      createServiceDefinition([...entries, entry('bonus')], {
        services: ['money', 'main'],
        placement: { wallet: 'money', bonus: 'main', chat: 'main' },
        remote: ['money'],
      }),
    ).toThrow(/need one home service; they are placed on money, main/);
  });
});

describe('placementDrift', () => {
  it('names the unplaced domain modules and the placed ids missing from the list', () => {
    const services = defineServices(
      defineExtensions([
        { id: 'wallet', path: '/w.js' },
        { id: 'chat', path: '/c.js' },
      ]),
      { services: ['money'], placement: { wallet: 'money', chat: 'money' } },
    );
    expect(
      placementDrift(
        [entry('wallet'), entry('bonus'), entry('broker', { kind: 'infra' }), entry('chat-remote')],
        services.select('money'),
      ),
    ).toEqual({ unplaced: ['bonus'], unregistered: ['chat'] });
  });
});
