import { errorMessage } from '../kernel/error-message.js';
import type { TokenCatalog } from '@openora/core/contracts';
import { Container } from '../kernel/index.js';
import type { ControlPort, Plugin, ServiceView } from './define-plugin.js';
import {
  assertDeclaredBindings,
  portName,
  serviceView,
  topoSort,
  validateEntries,
  type PluginEntry,
} from './load-plugins.js';
import { ModuleRegistryImpl } from './module-registry.js';
import {
  dependentsOf,
  RemoteDomainSelfRefusal,
  isRemoteModule,
  refuseTxBoundMoneyPorts,
  REMOTE_DOMAIN_NAMES,
  REMOTE_DOMAINS,
  type RemoteDomain,
  type RemoteModuleId,
} from './remote-modules.js';

const selectedService: unique symbol = Symbol('SelectedService');

export type ExtensionEntry = Readonly<Omit<PluginEntry, 'noRoutes'>>;

export function defineExtensions<const E extends readonly ExtensionEntry[]>(entries: E): E {
  return entries;
}

export type ModuleIdOf<E extends readonly ExtensionEntry[]> = Exclude<
  Exclude<E[number], { kind: 'infra' }>['id'],
  RemoteModuleId
>;

type Placement<Id extends string, S extends string> = { readonly [K in Id]: S };

type LiteralIds<E extends readonly ExtensionEntry[]> = string extends E[number]['id']
  ? {
      readonly 'defineServices needs the literal ids of defineExtensions, not a widened list': never;
    }
  : unknown;

export type SelectedService = {
  readonly name: string;
  readonly home: ReadonlyMap<string, string>;
  readonly remote: ReadonlyMap<RemoteDomain, string>;
  readonly [selectedService]: true;
};

export type ServiceDefinition<N extends string> = {
  select(name: N): SelectedService;
  parse(raw: string | undefined): SelectedService | null;
};

type ServicesSpec = {
  readonly services: readonly string[];
  readonly placement: Readonly<Record<string, string>>;
  readonly remote?: readonly RemoteDomain[];
};

export function defineServices<
  const E extends readonly ExtensionEntry[],
  const S extends readonly [string, ...string[]],
  const P extends Placement<ModuleIdOf<E>, S[number]>,
>(
  extensions: E & LiteralIds<E>,
  spec: {
    services: S;
    placement: P & Record<Exclude<Extract<keyof P, string>, ModuleIdOf<E>>, never>;
    remote?: readonly RemoteDomain[];
  },
): ServiceDefinition<S[number]> {
  return createServiceDefinition(extensions, spec);
}

export function createServiceDefinition(
  extensions: readonly ExtensionEntry[],
  spec: ServicesSpec,
): ServiceDefinition<string> {
  const names = [...spec.services];
  const duplicates = names.filter((name, i) => names.indexOf(name) !== i);
  if (duplicates.length > 0) {
    throw new Error(`defineServices declares service(s) more than once: ${duplicates.join(', ')}.`);
  }
  const declared = new Set<string>(names);
  const home = new Map<string, string>(Object.entries<string>(spec.placement));
  const listed = new Set(extensions.map((e) => e.id));
  const modules = new Set(
    extensions.filter((e) => e.kind !== 'infra' && !isRemoteModule(e.id)).map((e) => e.id),
  );
  const remotePlaced = [...home.keys()].filter(isRemoteModule);
  if (remotePlaced.length > 0) {
    throw new Error(
      `defineServices places ${remotePlaced.join(', ')}, a remote module. A remote module takes no ` +
        "placement: declare its domain in `remote` (eg remote: ['money']) and every service not " +
        'home to that domain loads it.',
    );
  }
  const unknown = [...home.keys()].filter((id) => !modules.has(id));
  if (unknown.length > 0) {
    throw new Error(
      `defineServices places ${unknown.join(', ')}, which the extension list has no module for. ` +
        'Infra overlays load in every service and take no placement.',
    );
  }
  const unplaced = [...modules].filter((id) => !home.has(id));
  if (unplaced.length > 0) {
    throw new Error(
      `defineServices gives no home service to ${unplaced.join(', ')}. Place every module of the ` +
        "extension list, or mark an infra overlay `kind: 'infra'`.",
    );
  }
  const stray = [...home].filter(([, service]) => !declared.has(service));
  if (stray.length > 0) {
    throw new Error(
      `defineServices places ${stray.map(([id, service]) => `${id} on "${service}"`).join(', ')}, ` +
        `which is not a declared service. Declared services: ${names.join(', ')}.`,
    );
  }
  const unknownDomains = (spec.remote ?? []).filter((d) => !REMOTE_DOMAIN_NAMES.includes(d));
  if (unknownDomains.length > 0) {
    throw new Error(
      `defineServices reaches ${unknownDomains.join(', ')} remotely, which is not a remote domain. ` +
        `Remote domains: ${REMOTE_DOMAIN_NAMES.join(', ')}.`,
    );
  }
  for (const domain of REMOTE_DOMAIN_NAMES) {
    domainHomes(domain, home);
  }
  const remote = new Map<RemoteDomain, string>(
    [...new Set(spec.remote ?? [])].map((domain) => [domain, remoteHome(domain, listed, home)]),
  );
  const select = (name: string): SelectedService => {
    if (!declared.has(name)) {
      throw new Error(
        `Unknown service "${name}". Declared services: ${names.join(', ')}. ` +
          'See docs/guides/split-deployment.md.',
      );
    }
    return { name, home, remote, [selectedService]: true };
  };
  const parse = (raw: string | undefined): SelectedService | null => {
    if (raw === undefined) {
      return null;
    }
    const name = raw.trim();
    if (name === '') {
      throw new Error(
        'The service name is set but blank. Unset it to boot the monolith, or name a declared ' +
          `service: ${names.join(', ')}.`,
      );
    }
    return select(name);
  };
  return { select, parse };
}

function remoteHome(
  domain: RemoteDomain,
  listed: ReadonlySet<string>,
  home: ReadonlyMap<string, string>,
): string {
  const { module, roots } = REMOTE_DOMAINS[domain];
  if (!listed.has(module)) {
    throw new Error(
      `defineServices reaches ${domain} remotely, but the extension list has no ${module}: add ` +
        `${module} to the extension list, or drop '${domain}' from \`remote\`.`,
    );
  }
  const [only] = domainHomes(domain, home);
  if (only === undefined) {
    throw new Error(
      `defineServices reaches ${domain} remotely, so its modules (${roots.join(', ')}) need one ` +
        'home service; they are placed on none.',
    );
  }
  return only;
}

function domainHomes(domain: RemoteDomain, home: ReadonlyMap<string, string>): string[] {
  const placed = REMOTE_DOMAINS[domain].roots.filter((root) => home.has(root));
  const homes = [...new Set(placed.flatMap((root) => home.get(root) ?? []))];
  if (homes.length > 1) {
    throw new Error(
      `defineServices places the ${domain} modules apart: the ${domain} modules ` +
        `(${placed.join(', ')}) need one home service; they are placed on ${homes.join(', ')}.`,
    );
  }
  return homes;
}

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

type ServicePlan<C extends TokenCatalog> = {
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
  const reached: RemoteDomain[] = [];
  for (const domain of REMOTE_DOMAIN_NAMES) {
    const key = REMOTE_DOMAINS[domain].env;
    const address = Boolean(env[key]);
    const home = service.remote.get(domain);
    if (home === undefined) {
      if (address) {
        throw new Error(
          `${key} is set, but defineServices does not reach ${domain} remotely, so service ` +
            `"${service.name}" would drop the ${domain} modules it derives. Declare ` +
            `remote: ['${domain}'] in defineServices, or unset ${key}.`,
        );
      }
      continue;
    }
    if (home === service.name) {
      if (address) {
        throw new Error(
          `Service "${service.name}" is home to the ${domain} modules, but ${key} is set: unset ` +
            `${key} here; only the services that reach ${domain} remotely set it.`,
        );
      }
      continue;
    }
    if (!address) {
      throw new Error(
        `Service "${service.name}" reaches ${domain} remotely, but ${key} is not set: set ${key} ` +
          `to the "${home}" service.`,
      );
    }
    reached.push(domain);
  }
  return reached;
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
  const binders = new Map<symbol, string[]>();
  const droppedBinders = new Map<symbol, string[]>();
  const resolvedBinders = new Map<symbol, string>();
  const failed: string[] = [];
  const order = registrationOrder(
    listed.flatMap((e) => plugins.get(e.id) ?? droppedPlugins.get(e.id) ?? []),
  );
  for (const plugin of order) {
    const isDropped = droppedPlugins.has(plugin.id);
    const probed = await probe(plugin, view, isDropped && selfRefusing.has(plugin.id));
    const declared = home.has(plugin.id) ? undefined : plugin.bindsPorts;
    if (probed.failure === undefined) {
      assertDeclaredBindings(plugin, probed.ports);
    }
    const { ports, failure } =
      declared === undefined || probed.failure === undefined
        ? probed
        : { ports: declared, failure: undefined };
    if (failure !== undefined) {
      failed.push(failure);
    }
    const into = isDropped ? droppedBinders : binders;
    for (const port of ports) {
      into.set(port, [...(into.get(port) ?? []), plugin.id]);
      resolvedBinders.set(port, plugin.id);
    }
  }
  return { binders, droppedBinders, resolvedBinders, order: order.map((p) => p.id), failed };
}

async function probe<C extends TokenCatalog>(
  plugin: Plugin<C>,
  view: ServiceView,
  selfRefusing: boolean,
): Promise<{ ports: readonly symbol[]; failure: string | undefined }> {
  const container = new Container<C>();
  const registry = new ModuleRegistryImpl<C>(container, view);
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

type Finding =
  | { kind: 'required'; owner: string; port: string; binders: readonly string[] }
  | { kind: 'control'; owner: string; port: string; boundBy: string; without: string }
  | {
      kind: 'dropped-control';
      owner: string;
      port: string;
      boundBy: string;
      domain: RemoteDomain;
      without: string;
    }
  | { kind: 'unknown-control'; owner: string; port: string; without: string }
  | { kind: 'reordered'; port: string; resolved: string; registeredLast: string }
  | {
      kind: 'overridden';
      owners: readonly string[];
      port: string;
      resolved: string;
      domain: RemoteDomain | undefined;
    };

function findingLine(finding: Finding) {
  switch (finding.kind) {
    case 'required':
      return finding.binders.length === 0
        ? ` - ${finding.owner} requires ${finding.port}, which no module in the plugin list binds`
        : ` - ${finding.owner} requires ${finding.port} (bound by ${finding.binders.join(', ')}, which left it unbound here)`;
    case 'control':
      return ` - ${finding.owner} runs without ${finding.port} (bound by ${finding.boundBy}): ${finding.without}`;
    case 'dropped-control':
      return ` - ${finding.owner} runs without ${finding.port} (bound by ${finding.boundBy}, which is not loaded because it depends on the ${finding.domain} modules this service reaches remotely): ${finding.without}`;
    case 'unknown-control':
      return ` - ${finding.owner} runs without ${finding.port}, and a module that failed to register may bind it: ${finding.without}`;
    case 'reordered':
      return ` - ${finding.port} resolves to ${finding.registeredLast} here, but the install resolves it to ${finding.resolved}: the service registered its modules out of the install's order`;
    case 'overridden':
      return finding.domain === undefined
        ? ` - ${finding.owners.join(', ')} binds ${finding.port}, but the install resolves it to ${finding.resolved}, which is not loaded`
        : ` - ${finding.owners.join(', ')} binds ${finding.port}, but the install resolves it to ${finding.resolved}, which is not loaded because it depends on the ${finding.domain} modules this service reaches remotely`;
  }
}

export async function assertServiceComplete<C extends TokenCatalog>(
  plan: ServicePlan<C>,
  registered: readonly string[],
) {
  const {
    selection,
    plugins,
    binders,
    droppedBinders,
    resolvedBinders,
    replaced,
    dropped,
    failed,
  } = plan;
  const findings: Finding[] = [];
  const loadedIds = new Set(plan.entries.map((e) => e.id));
  for (const [port, resolved] of resolvedBinders) {
    const owners = (binders.get(port) ?? []).filter((id) => loadedIds.has(id));
    if (owners.length > 0 && !replaced.has(port) && !loadedIds.has(resolved)) {
      findings.push({
        kind: 'overridden',
        owners,
        port: portName(port),
        resolved,
        domain: dropped.get(resolved),
      });
    }
    const registeredLast = registered.filter((id) => owners.includes(id)).at(-1);
    if (
      !replaced.has(port) &&
      loadedIds.has(resolved) &&
      registeredLast !== undefined &&
      registeredLast !== resolved
    ) {
      findings.push({ kind: 'reordered', port: portName(port), resolved, registeredLast });
    }
  }
  for (const entry of plan.entries) {
    for (const port of plugins.get(entry.id)?.requiresPorts ?? []) {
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
    ...plan.entries.flatMap((entry) =>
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
    const binder = boundBy ?? binders.get(port)?.at(-1) ?? droppedBinders.get(port)?.at(-1);
    const domain = binder === undefined ? undefined : dropped.get(binder);
    if (binder !== undefined && plugins.has(binder)) {
      findings.push({ kind: 'control', owner, port: portName(port), boundBy: binder, without });
    } else if (binder !== undefined && domain !== undefined) {
      findings.push({
        kind: 'dropped-control',
        owner,
        port: portName(port),
        boundBy: binder,
        domain,
        without,
      });
    } else if (binder === undefined && failed.length > 0) {
      findings.push({ kind: 'unknown-control', owner, port: portName(port), without });
    }
  }
  if (findings.length === 0) {
    return;
  }
  const unknownBinder = findings.some(
    (f) => (f.kind === 'required' && f.binders.length === 0) || f.kind === 'unknown-control',
  );
  throw new Error(
    `Service "${selection.service.name}" cannot boot without what it needs:\n` +
      `${findings.map(findingLine).join('\n')}\n` +
      (findings.some(({ kind }) => kind !== 'required')
        ? 'A split service may not skip a control the rest of its install enforces: load the ' +
          'module that binds each port, or bind the port in an overlay.'
        : 'Add the module that binds each port to the plugin list, or bind the port in an overlay.') +
      (unknownBinder && failed.length > 0
        ? `\nThese modules failed to register, so the ports they bind are unknown:\n${failed.join('\n')}`
        : ''),
  );
}
