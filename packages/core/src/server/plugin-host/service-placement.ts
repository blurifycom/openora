import type { PluginEntry } from './load-plugins.js';
import {
  isRemoteModule,
  REMOTE_DOMAIN_NAMES,
  REMOTE_DOMAINS,
  type RemoteDomain,
  type RemoteModuleId,
} from './remote-modules.js';
import { type SelectedService, selectedService } from './service-selection.js';

export {
  placementDrift,
  selectServiceEntries,
  type HostControl,
  type SelectedService,
  type ServiceSelection,
} from './service-selection.js';
export { assertServiceComplete } from './service-completeness.js';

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
