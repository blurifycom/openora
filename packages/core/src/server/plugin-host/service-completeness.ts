import type { TokenCatalog } from '@openora/core/contracts';
import { portName } from './load-plugins.js';
import type { RemoteDomain } from './remote-modules.js';
import type { ServicePlan } from './service-selection.js';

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

function resolutionFindings<C extends TokenCatalog>(
  { entries, binders, resolvedBinders, replaced, dropped }: ServicePlan<C>,
  registered: readonly string[],
): Finding[] {
  const loadedIds = new Set(entries.map((e) => e.id));
  return [...resolvedBinders].flatMap(([port, resolved]): Finding[] => {
    const owners = (binders.get(port) ?? []).filter((id) => loadedIds.has(id));
    if (replaced.has(port) || owners.length === 0) {
      return [];
    }
    if (!loadedIds.has(resolved)) {
      return [
        {
          kind: 'overridden',
          owners,
          port: portName(port),
          resolved,
          domain: dropped.get(resolved),
        },
      ];
    }
    const registeredLast = registered.filter((id) => owners.includes(id)).at(-1);
    return registeredLast === undefined || registeredLast === resolved
      ? []
      : [{ kind: 'reordered', port: portName(port), resolved, registeredLast }];
  });
}

function requiredFindings<C extends TokenCatalog>({
  selection,
  entries,
  plugins,
  binders,
}: ServicePlan<C>): Finding[] {
  return entries.flatMap(({ id }) =>
    (plugins.get(id)?.requiresPorts ?? [])
      .filter((port) => !selection.isBound(port))
      .map((port) => ({
        kind: 'required' as const,
        owner: id,
        port: portName(port),
        binders: binders.get(port) ?? [],
      })),
  );
}

function controlFindings<C extends TokenCatalog>({
  selection,
  entries,
  plugins,
  binders,
  droppedBinders,
  dropped,
  failed,
}: ServicePlan<C>): Finding[] {
  const controls = [
    ...entries.flatMap((entry) =>
      (plugins.get(entry.id)?.controlPorts ?? [])
        .filter((c) => !(c.routesOnly && entry.noRoutes))
        .map((c) => ({ ...c, owner: entry.id })),
    ),
    ...selection.hostControls,
  ];
  return controls
    .filter(({ port }) => !selection.isBound(port))
    .flatMap(({ owner, port, without, boundBy: declared }): Finding[] => {
      const finding = { owner, port: portName(port), without };
      const boundBy = declared ?? binders.get(port)?.at(-1) ?? droppedBinders.get(port)?.at(-1);
      if (boundBy === undefined) {
        return failed.length > 0 ? [{ kind: 'unknown-control', ...finding }] : [];
      }
      if (plugins.has(boundBy)) {
        return [{ kind: 'control', ...finding, boundBy }];
      }
      const domain = dropped.get(boundBy);
      return domain === undefined ? [] : [{ kind: 'dropped-control', ...finding, boundBy, domain }];
    });
}

export async function assertServiceComplete<C extends TokenCatalog>(
  plan: ServicePlan<C>,
  registered: readonly string[],
) {
  const { selection, failed } = plan;
  const findings = [
    ...resolutionFindings(plan, registered),
    ...requiredFindings(plan),
    ...controlFindings(plan),
  ];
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
