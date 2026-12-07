import { describe, expect, expectTypeOf, it } from 'vitest';
import { corePlugins, type CorePluginId } from '../core-plugins.js';
import type { PluginEntry } from '../load-plugins.js';
import {
  defineExtensions,
  defineServices,
  type ExtensionEntry,
  type ModuleIdOf,
  type SelectedService,
} from '../service-placement.js';
import type { CreateAppConfig } from '../../runtime/create-app.js';

const extensions = defineExtensions([
  { id: 'wallet', path: './wallet.js' },
  { id: 'chat', path: './chat.js', kind: 'module' },
  { id: 'broker', path: './broker.js', kind: 'infra' },
  { id: 'money-remote', path: './money-remote.js' },
]);

const services = ['money', 'main'] as const;

describe('defineServices types', () => {
  it('takes every domain module once and leaves infra overlays out', () => {
    expectTypeOf<ModuleIdOf<typeof extensions>>().toEqualTypeOf<'wallet' | 'chat'>();
    const defined = defineServices(extensions, {
      services,
      placement: { wallet: 'money', chat: 'main' },
    });
    expectTypeOf(defined.select('money')).toEqualTypeOf<SelectedService>();
    expect(defined.select('main').name).toBe('main');
  });

  it('keeps the literal ids of corePlugins and an overlay next to them', () => {
    const withOverlay = () =>
      defineExtensions([...corePlugins(), { id: 'overlay', path: './o.js' }]);
    expectTypeOf<ModuleIdOf<ReturnType<typeof withOverlay>>>().toEqualTypeOf<
      Exclude<CorePluginId, 'chat-remote' | 'money-remote'> | 'overlay'
    >();
  });

  it('requires createApp to name its service, null for the monolith', () => {
    expectTypeOf<CreateAppConfig['service']>().toEqualTypeOf<SelectedService | null>();
    expectTypeOf<{ plugins: [] }>().not.toExtend<CreateAppConfig>();
    expectTypeOf<{ plugins: []; service: null }>().toExtend<CreateAppConfig>();
  });

  it('refuses a misspelled id', () => {
    expect(() =>
      defineServices(extensions, {
        services,
        // @ts-expect-error
        placement: { walet: 'money', chat: 'main' },
      }),
    ).toThrow(/walet/);
  });

  it('refuses a placement that leaves a module out', () => {
    expect(() =>
      defineServices(extensions, {
        services,
        // @ts-expect-error
        placement: { wallet: 'money' },
      }),
    ).toThrow(/gives no home service to chat/);
  });

  it('refuses an id the extension list does not have', () => {
    expect(() =>
      defineServices(extensions, {
        services,
        // @ts-expect-error
        placement: { wallet: 'money', chat: 'main', bonus: 'main' },
      }),
    ).toThrow(/bonus/);
  });

  it('refuses an infra overlay in the placement', () => {
    expect(() =>
      defineServices(extensions, {
        services,
        // @ts-expect-error
        placement: { wallet: 'money', chat: 'main', broker: 'main' },
      }),
    ).toThrow(/broker/);
  });

  it('refuses a service that is not declared', () => {
    expect(() =>
      defineServices(extensions, {
        services,
        // @ts-expect-error
        placement: { wallet: 'ledger', chat: 'main' },
      }),
    ).toThrow(/ledger/);
  });

  it('refuses to select a service that is not declared', () => {
    const defined = defineServices(extensions, {
      services,
      placement: { wallet: 'money', chat: 'main' },
    });
    // @ts-expect-error
    expect(() => defined.select('typo')).toThrow(/typo/);
  });

  it('refuses a hand-built selection', () => {
    // @ts-expect-error
    const forged: SelectedService = { name: 'money', home: new Map() };
    expect(forged.name).toBe('money');
  });

  it('refuses a remote module in the placement', () => {
    expect(() =>
      defineServices(extensions, {
        services,
        // @ts-expect-error
        placement: { wallet: 'money', chat: 'main', 'money-remote': 'main' },
      }),
    ).toThrow(/money-remote, a remote module/);
  });

  it('takes only a remote domain it knows', () => {
    defineServices(extensions, {
      services,
      placement: { wallet: 'money', chat: 'main' },
      remote: ['money'],
    });
    expect(() =>
      defineServices(extensions, {
        services,
        placement: { wallet: 'money', chat: 'main' },
        // @ts-expect-error
        remote: ['ledger'],
      }),
    ).toThrow(/ledger remotely, which is not a remote domain/);
  });

  it.each<[string, readonly ExtensionEntry[]]>([
    ['PluginEntry[]', [{ id: 'wallet', path: './wallet.js' }] satisfies PluginEntry[]],
    ['readonly ExtensionEntry[]', [{ id: 'wallet', path: './wallet.js' }]],
  ])('refuses a widened %s at compile time and an empty placement at runtime', (_label, list) => {
    const widened: PluginEntry[] = [...list];
    const readonlyWidened: readonly ExtensionEntry[] = list;
    // @ts-expect-error
    expect(() => defineServices(widened, { services, placement: {} })).toThrow(
      /gives no home service to wallet/,
    );
    // @ts-expect-error
    expect(() => defineServices(readonlyWidened, { services, placement: {} })).toThrow(
      /gives no home service to wallet/,
    );
  });
});
