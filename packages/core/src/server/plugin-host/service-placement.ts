import type { TokenCatalog } from '@openora/core/contracts';
import { Container } from '../kernel/index.js';
import type { ControlPort, Plugin } from './define-plugin.js';
import { portName, serviceView, validateEntries, type PluginEntry } from './load-plugins.js';
import { ModuleRegistryImpl } from './module-registry.js';

const selectedService: unique symbol = Symbol('SelectedService');

export type ExtensionEntry = {
  readonly id: string;
  readonly path: string;
  readonly kind?: 'module' | 'infra';
};

export function defineExtensions<const E extends readonly ExtensionEntry[]>(entries: E): E {
  return entries;
}

export type ModuleIdOf<E extends readonly ExtensionEntry[]> = Exclude<
  E[number],
  { kind: 'infra' }
>['id'];

export type Placement<Id extends string, S extends string> = { readonly [K in Id]: S };

export type SelectedService = {
  readonly name: string;
  readonly home: ReadonlyMap<string, string>;
  readonly [selectedService]: true;
};

export type ServiceDefinition<Id extends string, N extends string> = {
  readonly names: readonly N[];
  readonly placement: Placement<Id, N>;
  select(name: N): SelectedService;
  parse(raw: string | undefined): SelectedService;
};

export function defineServices<
  const E extends readonly ExtensionEntry[],
  const S extends readonly [string, ...string[]],
  const P extends Placement<ModuleIdOf<E>, S[number]>,
>(
  extensions: E,
  spec: {
    services: S;
    placement: P & Record<Exclude<Extract<keyof P, string>, ModuleIdOf<E>>, never>;
  },
): ServiceDefinition<ModuleIdOf<E>, S[number]> {
  const names: readonly S[number][] = [...spec.services];
  const duplicates = names.filter((name, i) => names.indexOf(name) !== i);
  if (duplicates.length > 0) {
    throw new Error(`defineServices declares service(s) more than once: ${duplicates.join(', ')}.`);
  }
  const declared = new Set<string>(names);
  const home = new Map<string, string>(Object.entries<string>(spec.placement));
  const modules = new Set(extensions.filter((e) => e.kind !== 'infra').map((e) => e.id));
  const unknown = [...home.keys()].filter((id) => !modules.has(id));
  if (unknown.length > 0) {
    throw new Error(
      `defineServices places ${unknown.join(', ')}, which the extension list has no module for. ` +
        'Infra overlays load in every service and take no placement.',
    );
  }
  const stray = [...home].filter(([, service]) => !declared.has(service));
  if (stray.length > 0) {
    throw new Error(
      `defineServices places ${stray.map(([id, service]) => `${id} on "${service}"`).join(', ')}, ` +
        `which is not a declared service. Declared services: ${names.join(', ')}.`,
    );
  }
  const select = (name: string): SelectedService => {
    if (!declared.has(name)) {
      throw new Error(
        `Unknown service "${name}". Declared services: ${names.join(', ')}. ` +
          'See docs/guides/split-deployment.md.',
      );
    }
    return { name, home, [selectedService]: true };
  };
  return {
    names,
    placement: spec.placement,
    select,
    parse: (raw) => select(raw?.trim() ?? ''),
  };
}

export function placementDrift(entries: readonly PluginEntry[], service: SelectedService) {
  const listed = new Set(entries.map((e) => e.id));
  return {
    unplaced: entries.filter((e) => e.kind !== 'infra' && !service.home.has(e.id)).map((e) => e.id),
    unregistered: [...service.home.keys()].filter((id) => !listed.has(id)),
  };
}

export type HostControl<C extends TokenCatalog> = ControlPort<C> & {
  owner: string;
};

export type ServiceSelection<C extends TokenCatalog> = {
  entries: readonly PluginEntry[];
  service: SelectedService;
  readPlugin: (entry: PluginEntry) => Promise<Plugin<C>>;
  hostControls: readonly HostControl<C>[];
  isBound: (port: C[keyof C]) => boolean;
};

type Port<C extends TokenCatalog> = C[keyof C];

function homeIds(entries: readonly PluginEntry[], service: SelectedService) {
  return new Set(
    entries
      .filter((e) => e.kind === 'infra' || service.home.get(e.id) === service.name)
      .map((e) => e.id),
  );
}

async function readPlugins<C extends TokenCatalog>(selection: ServiceSelection<C>) {
  const plugins = new Map<string, Plugin<C>>();
  for (const entry of selection.entries) {
    plugins.set(entry.id, await selection.readPlugin(entry));
  }
  return plugins;
}

function portsOf<C extends TokenCatalog>(
  plugins: Iterable<Plugin<C>>,
  hostControls: readonly HostControl<C>[],
) {
  return [
    ...[...plugins].flatMap((plugin) => [
      ...(plugin.requiresPorts ?? []),
      ...(plugin.controlPorts ?? []).map(({ port }) => port),
      ...(plugin.optionalPorts ?? []).map(({ port }) => port),
    ]),
    ...hostControls.map(({ port }) => port),
  ];
}

async function portBinders<C extends TokenCatalog>(
  plugins: readonly Plugin<C>[],
  ports: readonly Port<C>[],
  selection: ServiceSelection<C>,
) {
  const home = homeIds(selection.entries, selection.service);
  const view = serviceView(
    selection.service.name,
    selection.entries.map((e) => (home.has(e.id) ? e : { ...e, noRoutes: true })),
  );
  const binders = new Map<symbol, string[]>();
  const failed: string[] = [];
  for (const plugin of plugins) {
    const container = new Container<C>();
    const registry = new ModuleRegistryImpl<C>(container, view);
    registry.setOwner(plugin.id);
    try {
      await plugin.register(registry);
    } catch (err) {
      failed.push(` - ${plugin.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const port of ports.filter((p) => container.has(p))) {
      binders.set(port, [...(binders.get(port) ?? []), plugin.id]);
    }
  }
  return { binders, failed };
}

function closure<C extends TokenCatalog>(
  home: ReadonlySet<string>,
  plugins: ReadonlyMap<string, Plugin<C>>,
  binders: ReadonlyMap<symbol, readonly string[]>,
  selection: Pick<ServiceSelection<C>, 'hostControls' | 'isBound'>,
) {
  const loaded = new Set(home);
  const routeless = new Set<string>();
  const missing = new Map<string, string[]>();

  const load = (id: string) => {
    if (!loaded.has(id)) {
      loaded.add(id);
      routeless.add(id);
    }
  };
  const lastBinder = (port: Port<C>) => binders.get(port)?.at(-1);
  const bound = (port: Port<C>) =>
    selection.isBound(port) || (binders.get(port) ?? []).some((id) => loaded.has(id));
  const bindIfUnbound = (port: Port<C>, binder = lastBinder(port)) => {
    if (binder !== undefined && plugins.has(binder) && !bound(port)) {
      load(binder);
    }
  };

  const read = new Set<string>();
  let hostRead = false;
  for (;;) {
    const unread = [...loaded].filter((id) => !read.has(id));
    if (unread.length === 0 && hostRead) {
      return { routeless, missing };
    }
    for (const id of unread) {
      read.add(id);
      const plugin = plugins.get(id);
      for (const dep of plugin?.dependsOn ?? []) {
        if (plugins.has(dep)) {
          load(dep);
        } else {
          missing.set(dep, [...(missing.get(dep) ?? []), id]);
        }
      }
      for (const port of plugin?.requiresPorts ?? []) {
        bindIfUnbound(port);
      }
      for (const control of plugin?.controlPorts ?? []) {
        if (!(control.routesOnly && routeless.has(id))) {
          bindIfUnbound(control.port, control.boundBy ?? lastBinder(control.port));
        }
      }
      for (const { port } of plugin?.optionalPorts ?? []) {
        bindIfUnbound(port);
      }
    }
    if (unread.length === 0) {
      hostRead = true;
      for (const control of selection.hostControls) {
        bindIfUnbound(control.port, control.boundBy ?? lastBinder(control.port));
      }
    }
  }
}

export async function selectServiceEntries<C extends TokenCatalog>(
  selection: ServiceSelection<C>,
): Promise<PluginEntry[]> {
  validateEntries(selection.entries);
  const plugins = await readPlugins(selection);
  const { binders } = await portBinders(
    [...plugins.values()],
    portsOf(plugins.values(), selection.hostControls),
    selection,
  );
  const home = homeIds(selection.entries, selection.service);
  const { routeless, missing } = closure(home, plugins, binders, selection);
  if (missing.size > 0) {
    throw new Error(
      `Service "${selection.service.name}" needs modules the plugin list does not have:\n` +
        [...missing]
          .map(([id, requiredBy]) => ` - ${id} (required by ${requiredBy.join(', ')})`)
          .join('\n') +
        '\nAdd each to the plugin list and place it on a service.',
    );
  }
  return selection.entries
    .filter((e) => home.has(e.id) || routeless.has(e.id))
    .map((e) => (routeless.has(e.id) ? { ...e, noRoutes: true } : e));
}

type Finding =
  | { kind: 'required'; owner: string; port: string; binders: readonly string[] }
  | { kind: 'control'; owner: string; port: string; boundBy: string; without: string };

function findingLine(finding: Finding) {
  switch (finding.kind) {
    case 'required':
      return finding.binders.length === 0
        ? ` - ${finding.owner} requires ${finding.port}, which no module in the plugin list binds`
        : ` - ${finding.owner} requires ${finding.port} (bound by ${finding.binders.join(', ')}, which left it unbound here)`;
    case 'control':
      return ` - ${finding.owner} runs without ${finding.port} (bound by ${finding.boundBy}): ${finding.without}`;
  }
}

export async function assertServiceComplete<C extends TokenCatalog>(
  selection: ServiceSelection<C> & { loaded: readonly PluginEntry[] },
) {
  const plugins = await readPlugins(selection);
  const loadedIds = new Set(selection.loaded.map(({ id }) => id));
  const { binders, failed } = await portBinders(
    [...plugins.values()].filter(({ id }) => !loadedIds.has(id)),
    portsOf(plugins.values(), selection.hostControls),
    selection,
  );
  const findings: Finding[] = [];
  for (const entry of selection.loaded) {
    const plugin = plugins.get(entry.id);
    for (const port of plugin?.requiresPorts ?? []) {
      if (!selection.isBound(port)) {
        findings.push({
          kind: 'required',
          owner: entry.id,
          port: portName(port),
          binders: binders.get(port) ?? [],
        });
      }
    }
  }
  const controls = [
    ...selection.loaded.flatMap((entry) =>
      (plugins.get(entry.id)?.controlPorts ?? [])
        .filter((c) => !(c.routesOnly && entry.noRoutes))
        .map((c) => ({ ...c, owner: entry.id })),
    ),
    ...selection.hostControls,
  ];
  for (const { owner, port, without, boundBy } of controls) {
    if (selection.isBound(port)) {
      continue;
    }
    const binder = boundBy ?? binders.get(port)?.at(-1);
    if (binder !== undefined && plugins.has(binder)) {
      findings.push({ kind: 'control', owner, port: portName(port), boundBy: binder, without });
    }
  }
  if (findings.length === 0) {
    return;
  }
  const unknownBinder = findings.some((f) => f.kind === 'required' && f.binders.length === 0);
  throw new Error(
    `Service "${selection.service.name}" cannot boot without what it needs:\n` +
      `${findings.map(findingLine).join('\n')}\n` +
      (findings.some(({ kind }) => kind === 'control')
        ? 'A split service may not skip a control the rest of its install enforces: load the ' +
          'module that binds each port, or bind the port in an overlay.'
        : 'Add the module that binds each port to the plugin list, or bind the port in an overlay.') +
      (unknownBinder && failed.length > 0
        ? `\nThese modules failed to register, so the ports they bind are unknown:\n${failed.join('\n')}`
        : ''),
  );
}
