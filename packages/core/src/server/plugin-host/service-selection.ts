import { errorMessage } from '../kernel/error-message.js';
import type { TokenCatalog } from '@openora/core/contracts';
import { createContainer, foldAsync } from '../kernel/index.js';
import type { ControlPort, Plugin, ServiceView } from './define-plugin.js';
import {
  assertDeclaredBindings,
  serviceView,
  topoSort,
  validateEntries,
  type PluginEntry,
} from './load-plugins.js';
import { createModuleRegistry } from './module-registry.js';
import {
  dependentsOf,
  RemoteDomainSelfRefusal,
  isRemoteModule,
  refuseTxBoundMoneyPorts,
  REMOTE_DOMAIN_NAMES,
  REMOTE_DOMAINS,
  type RemoteDomain,
} from './remote-modules.js';

export const selectedService: unique symbol = Symbol('SelectedService');

export type SelectedService = {
  readonly name: string;
  readonly home: ReadonlyMap<string, string>;
  readonly remote: ReadonlyMap<RemoteDomain, string>;
  readonly [selectedService]: true;
};

export function placementDrift(entries: readonly PluginEntry[], service: SelectedService) {
  const listed = new Set(entries.map((e) => e.id));
  return {
    unplaced: entries
      .filter((e) => e.kind !== 'infra' && !isRemoteModule(e.id) && !service.home.has(e.id))
      .map((e) => e.id),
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
  env?: NodeJS.ProcessEnv;
};

export type ServicePlan<C extends TokenCatalog> = {
  selection: ServiceSelection<C>;
  entries: readonly PluginEntry[];
  plugins: ReadonlyMap<string, Plugin<C>>;
  binders: ReadonlyMap<symbol, readonly string[]>;
  droppedBinders: ReadonlyMap<symbol, readonly string[]>;
  resolvedBinders: ReadonlyMap<symbol, string>;
  order: readonly string[];
  replaced: ReadonlySet<symbol>;
  dropped: ReadonlyMap<string, RemoteDomain>;
  failed: readonly string[];
};

type Port<C extends TokenCatalog> = C[keyof C];

function homeIds(entries: readonly PluginEntry[], service: SelectedService) {
  return new Set(
    entries
      .filter((e) => e.kind === 'infra' || service.home.get(e.id) === service.name)
      .map((e) => e.id),
  );
}

function remoteReach(service: SelectedService, env: NodeJS.ProcessEnv): RemoteDomain[] {
  return REMOTE_DOMAIN_NAMES.filter((domain) => isReachedRemotely(service, domain, env));
}

function isReachedRemotely(
  service: SelectedService,
  domain: RemoteDomain,
  env: NodeJS.ProcessEnv,
): boolean {
  const key = REMOTE_DOMAINS[domain].env;
  const address = Boolean(env[key]);
  const home = service.remote.get(domain);
  if (home === undefined && address) {
    throw new Error(
      `${key} is set, but defineServices does not reach ${domain} remotely, so service ` +
        `"${service.name}" would drop the ${domain} modules it derives. Declare ` +
        `remote: ['${domain}'] in defineServices, or unset ${key}.`,
    );
  }
  if (home === service.name && address) {
    throw new Error(
      `Service "${service.name}" is home to the ${domain} modules, but ${key} is set: unset ` +
        `${key} here; only the services that reach ${domain} remotely set it.`,
    );
  }
  if (home === undefined || home === service.name) {
    return false;
  }
  if (!address) {
    throw new Error(
      `Service "${service.name}" reaches ${domain} remotely, but ${key} is not set: set ${key} ` +
        `to the "${home}" service.`,
    );
  }
  return true;
}

async function candidatesFor<C extends TokenCatalog>(selection: ServiceSelection<C>) {
  const { service } = selection;
  const reached = remoteReach(service, selection.env ?? process.env);
  const read = new Map<string, Plugin<C>>();
  for (const entry of selection.entries) {
    read.set(entry.id, await selection.readPlugin(entry));
  }
  const dropped = dependentsOf([...read.values()], reached);
  const stranded = selection.entries.filter(
    (e) => dropped.has(e.id) && (e.kind === 'infra' || service.home.get(e.id) === service.name),
  );
  if (stranded.length > 0) {
    throw new Error(
      `Service "${service.name}" ` +
        stranded
          .map(
            (e) =>
              `${e.kind === 'infra' ? 'loads the infra overlay' : 'is home to'} ${e.id}, which ` +
              `depends on the ${dropped.get(e.id)} modules it reaches remotely`,
          )
          .join('; ') +
        '. Place each as a module on the home service of the domain it depends on.',
    );
  }
  const remoteModules = new Set<string>(reached.map((domain) => REMOTE_DOMAINS[domain].module));
  const absent = [...remoteModules].filter((id) => !selection.entries.some((e) => e.id === id));
  if (absent.length > 0) {
    throw new Error(
      `Service "${service.name}" reaches a domain remotely, but the plugin list has no ` +
        `${absent.join(', ')}. Add it to the plugin list.`,
    );
  }
  const entries = selection.entries.filter(
    (e) => !dropped.has(e.id) && (!isRemoteModule(e.id) || remoteModules.has(e.id)),
  );
  const plugins = new Map(entries.flatMap((e) => read.get(e.id) ?? []).map((p) => [p.id, p]));
  const droppedPlugins = new Map(
    [...read.values()].filter((p) => dropped.has(p.id)).map((p) => [p.id, p]),
  );
  return { entries, plugins, droppedPlugins, dropped, remoteModules, reached };
}

function registrationOrder<C extends TokenCatalog>(plugins: readonly Plugin<C>[]) {
  const ids = new Set(plugins.map((p) => p.id));
  const byId = new Map(plugins.map((p) => [p.id, p]));
  return topoSort(
    plugins.map((p) => ({ ...p, dependsOn: (p.dependsOn ?? []).filter((id) => ids.has(id)) })),
  ).flatMap((p) => byId.get(p.id) ?? []);
}

async function portBinders<C extends TokenCatalog>(
  listed: readonly PluginEntry[],
  entries: readonly PluginEntry[],
  plugins: ReadonlyMap<string, Plugin<C>>,
  droppedPlugins: ReadonlyMap<string, Plugin<C>>,
  reached: readonly RemoteDomain[],
  service: SelectedService,
) {
  const home = homeIds(entries, service);
  const view = serviceView(
    service.name,
    entries.map((e) => (home.has(e.id) ? e : { ...e, noRoutes: true })),
  );
  const selfRefusing = new Set<string>(reached.flatMap((d) => REMOTE_DOMAINS[d].roots));
  const order = registrationOrder(
    listed.flatMap((e) => plugins.get(e.id) ?? droppedPlugins.get(e.id) ?? []),
  );
  const probes = await foldAsync(order, {
    seed: [] as (Awaited<ReturnType<typeof probe>> & { id: string; isDropped: boolean })[],
    step: async (done, plugin) => {
      const isDropped = droppedPlugins.has(plugin.id);
      const probed = await probe(plugin, view, isDropped && selfRefusing.has(plugin.id));
      if (probed.failure === undefined) {
        assertDeclaredBindings(plugin, probed.ports);
      }
      const declared = home.has(plugin.id) ? undefined : plugin.bindsPorts;
      const known =
        declared === undefined || probed.failure === undefined
          ? probed
          : { ports: declared, failure: undefined };
      return [...done, { ...known, id: plugin.id, isDropped }];
    },
  });
  return {
    binders: bindersByPort(probes.filter(({ isDropped }) => !isDropped)),
    droppedBinders: bindersByPort(probes.filter(({ isDropped }) => isDropped)),
    resolvedBinders: new Map(
      probes.flatMap(({ id, ports }) => ports.map((port) => [port, id] as const)),
    ),
    order: order.map((p) => p.id),
    failed: probes.flatMap(({ failure }) => failure ?? []),
  };
}

function bindersByPort(probes: readonly { id: string; ports: readonly symbol[] }[]) {
  const binders = new Map<symbol, string[]>();
  for (const { id, ports } of probes) {
    for (const port of ports) {
      binders.set(port, [...(binders.get(port) ?? []), id]);
    }
  }
  return binders;
}

async function probe<C extends TokenCatalog>(
  plugin: Plugin<C>,
  view: ServiceView,
  selfRefusing: boolean,
): Promise<{ ports: readonly symbol[]; failure: string | undefined }> {
  const container = createContainer<C>();
  const registry = createModuleRegistry<C>(container, view);
  registry.setOwner(plugin.id);
  try {
    await plugin.register(registry);
    return { ports: container.boundTokens(), failure: undefined };
  } catch (err) {
    const expected = selfRefusing && err instanceof RemoteDomainSelfRefusal;
    return {
      ports: container.boundTokens(),
      failure: expected ? undefined : ` - ${plugin.id}: ${errorMessage(err)}`,
    };
  }
}

function closure<C extends TokenCatalog>({
  home,
  routeless: seeded,
  plugins,
  binders,
  resolvedBinders,
  replaced,
  selection,
}: {
  home: ReadonlySet<string>;
  routeless: ReadonlySet<string>;
  plugins: ReadonlyMap<string, Plugin<C>>;
  binders: ReadonlyMap<symbol, readonly string[]>;
  resolvedBinders: ReadonlyMap<symbol, string>;
  replaced: ReadonlySet<symbol>;
  selection: Pick<ServiceSelection<C>, 'hostControls' | 'isBound'>;
}) {
  const loaded = new Set([...home, ...seeded]);
  const routeless = new Set(seeded);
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
  for (;;) {
    const unread = [...loaded].filter((id) => !read.has(id));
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
    }
    if (unread.length === 0) {
      const before = loaded.size;
      for (const control of selection.hostControls) {
        bindIfUnbound(control.port, control.boundBy ?? lastBinder(control.port));
      }
      for (const [port, resolved] of resolvedBinders) {
        const bindsHere = (binders.get(port) ?? []).some((id) => loaded.has(id));
        if (bindsHere && !replaced.has(port) && plugins.has(resolved)) {
          load(resolved);
        }
      }
      if (loaded.size === before) {
        return { routeless, missing };
      }
    }
  }
}

export async function selectServiceEntries<C extends TokenCatalog>(
  selection: ServiceSelection<C>,
): Promise<ServicePlan<C>> {
  validateEntries(selection.entries);
  const { entries, plugins, droppedPlugins, dropped, remoteModules, reached } =
    await candidatesFor(selection);
  const { binders, droppedBinders, resolvedBinders, order, failed } = await portBinders(
    selection.entries,
    entries,
    plugins,
    droppedPlugins,
    reached,
    selection.service,
  );
  const replaced = new Set(
    [...binders].filter(([, ids]) => ids.some((id) => remoteModules.has(id))).map(([port]) => port),
  );
  const home = homeIds(entries, selection.service);
  const { routeless, missing } = closure({
    home,
    routeless: remoteModules,
    plugins,
    binders,
    resolvedBinders,
    replaced,
    selection,
  });
  if (missing.size > 0) {
    throw new Error(
      `Service "${selection.service.name}" needs modules the plugin list does not have:\n` +
        [...missing]
          .map(([id, requiredBy]) => ` - ${id} (required by ${requiredBy.join(', ')})`)
          .join('\n') +
        '\nAdd each to the plugin list and place it on a service.',
    );
  }
  const loaded = entries
    .filter((e) => home.has(e.id) || routeless.has(e.id))
    .map((e) => (routeless.has(e.id) ? { ...e, noRoutes: true } : e));
  if (reached.includes('money')) {
    refuseTxBoundMoneyPorts(loaded.flatMap((e) => plugins.get(e.id) ?? []));
  }
  return {
    selection,
    entries: loaded,
    plugins,
    binders,
    droppedBinders,
    resolvedBinders,
    order,
    replaced,
    dropped,
    failed,
  };
}
