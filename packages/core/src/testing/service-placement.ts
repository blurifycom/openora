import type { ServiceView } from '../server/plugin-host/define-plugin.js';
import { MONOLITH_SERVICE } from '../server/plugin-host/module-registry.js';
import { isRemoteModule, type RemoteDomain } from '../server/plugin-host/remote-modules.js';
import {
  createServiceDefinition,
  type ExtensionEntry,
  type ServiceDefinition,
} from '../server/plugin-host/service-placement.js';

export function serviceViewFor(served?: readonly string[], name = 'platform'): ServiceView {
  return served === undefined ? MONOLITH_SERVICE : { name, serves: (id) => served.includes(id) };
}

export function servicesByHome<const S extends readonly [string, ...string[]]>(
  extensions: readonly ExtensionEntry[],
  spec: { services: S; homeOf: (id: string) => S[number]; remote?: readonly RemoteDomain[] },
): ServiceDefinition<S[number]> {
  return createServiceDefinition(extensions, {
    services: spec.services,
    placement: Object.fromEntries(
      extensions
        .filter((e) => e.kind !== 'infra' && !isRemoteModule(e.id))
        .map((e) => [e.id, spec.homeOf(e.id)]),
    ),
    ...(spec.remote ? { remote: spec.remote } : {}),
  });
}
