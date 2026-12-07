import { describe, expect, expectTypeOf, it } from 'vitest';
import { corePlugins, type CorePluginId } from '../core-plugins.js';
import {
  defineExtensions,
  defineServices,
  type ModuleIdOf,
  type SelectedService,
} from '../service-placement.js';

const extensions = defineExtensions([
  { id: 'wallet', path: './wallet.js' },
  { id: 'chat', path: './chat.js', kind: 'module' },
  { id: 'broker', path: './broker.js', kind: 'infra' },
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
    expectTypeOf(defined.names).toEqualTypeOf<readonly ('money' | 'main')[]>();
    expect(defined.select('main').name).toBe('main');
  });

  it('keeps the literal ids of corePlugins and an overlay next to them', () => {
    const withOverlay = () =>
      defineExtensions([...corePlugins(), { id: 'overlay', path: './o.js' }]);
    expectTypeOf<ModuleIdOf<ReturnType<typeof withOverlay>>>().toEqualTypeOf<
      CorePluginId | 'overlay'
    >();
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
    defineServices(extensions, {
      services,
      // @ts-expect-error
      placement: { wallet: 'money' },
    });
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
});
