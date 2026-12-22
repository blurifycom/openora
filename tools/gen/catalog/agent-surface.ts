import { readFileSync } from 'node:fs';
import {
  topLevelSegments,
  LEADING_COMMENTS,
  objectEntries,
  callObjectArguments,
} from './source-scanner.js';
import { moduleSrcDirs } from './modules.js';
import { walk, repoRoot } from './repo.js';

type AgentIam = { resource: string; action: string };

type AgentToolInfo = {
  id: string;
  module: string;
  file: string;
  title: string | null;
  description: string | null;
  class: string | null;
  schemaVersion: number | null;
  iam: AgentIam | null;
};

type AgentActionInfo = {
  id: string;
  module: string;
  file: string;
  title: string | null;
  description: string | null;
  schemaVersion: number | null;
  iam: AgentIam | null;
  reversible: boolean | null;
  benefitsPlayer: boolean | null;
  benefitsPlayerWhen: AgentPayloadMatch | null;
  distinctBy: string | null;
};

type AgentPayloadMatch = { field: string; values: string[] };

const STRING_LITERAL = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`$]*`/g;

function stringLiteral(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  const parts = [...value.matchAll(STRING_LITERAL)].map((m) => m[0]);
  if (parts.length === 0 || value.replace(STRING_LITERAL, '').replace(/[\s+]/g, '') !== '') {
    return null;
  }
  return parts.map((p) => p.slice(1, -1).replace(/\\(.)/g, '$1')).join('');
}

function numberLiteral(value: string | undefined): number | null {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : null;
}

function booleanLiteral(value: string | undefined): boolean | null {
  return value === 'true' ? true : value === 'false' ? false : null;
}

function stringArrayLiteral(value: string | undefined): string[] | null {
  const body = value?.match(/^\[([\s\S]*)\]$/)?.[1];
  if (body === undefined) {
    return null;
  }
  const items = topLevelSegments(body)
    .map((item) => item.replace(LEADING_COMMENTS, '').trim())
    .filter((item) => item.length > 0)
    .map((item) => stringLiteral(item));
  return items.every((item): item is string => item !== null) ? items : null;
}

function payloadMatchLiteral(value: string | undefined): AgentPayloadMatch | null {
  const body = value?.match(/^\{([\s\S]*)\}$/)?.[1];
  if (body === undefined) {
    return null;
  }
  const entries = objectEntries(body);
  const field = stringLiteral(entries.get('field'));
  const values = stringArrayLiteral(entries.get('values'));
  return field && values && values.length > 0 ? { field, values } : null;
}

function optionalLiteral<T>(
  entries: Map<string, string>,
  key: string,
  parse: (value: string | undefined) => T | null,
  where: string,
): T | null {
  if (!entries.has(key)) {
    return null;
  }
  const parsed = parse(entries.get(key));
  if (parsed === null) {
    console.warn(`[catalog] ${where}: ${key} is not a literal - catalogued as absent`);
  }
  return parsed;
}

function iamLiteral(value: string | undefined): AgentIam | null {
  const body = value?.match(/^\{([\s\S]*)\}$/)?.[1];
  if (body === undefined) {
    return null;
  }
  const entries = objectEntries(body);
  const resource = stringLiteral(entries.get('resource'));
  const action = stringLiteral(entries.get('action'));
  return resource && action ? { resource, action } : null;
}

export function collectAgentSurface(): { tools: AgentToolInfo[]; actions: AgentActionInfo[] } {
  const tools: AgentToolInfo[] = [];
  const actions: AgentActionInfo[] = [];
  for (const { id: module, srcDir } of moduleSrcDirs()) {
    const files = walk(srcDir, '.ts').filter(
      (f) => !f.includes('/__tests__/') && !f.endsWith('.d.ts'),
    );
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const file = f.replace(`${repoRoot}/`, '');
      for (const [fnName, kind] of [
        ['defineMcpTool', 'tool'],
        ['defineActionType', 'action'],
      ] as const) {
        for (const body of callObjectArguments(src, fnName, file)) {
          const entries = objectEntries(body);
          const id = stringLiteral(entries.get('id'));
          if (!id) {
            console.warn(`[catalog] ${file}: ${fnName}({...}) without a literal id - skipped`);
            continue;
          }
          const common = {
            id,
            module,
            file,
            title: stringLiteral(entries.get('title')),
            description: stringLiteral(entries.get('description')),
            schemaVersion: numberLiteral(entries.get('schemaVersion')),
            iam: iamLiteral(entries.get('iam')),
          };
          if (kind === 'tool') {
            tools.push({ ...common, class: stringLiteral(entries.get('class')) });
          } else {
            actions.push({
              ...common,
              reversible: booleanLiteral(entries.get('reversible')),
              benefitsPlayer: entries.has('benefitsPlayer')
                ? booleanLiteral(entries.get('benefitsPlayer'))
                : false,
              benefitsPlayerWhen: optionalLiteral(
                entries,
                'benefitsPlayerWhen',
                payloadMatchLiteral,
                `${file} ${id}`,
              ),
              distinctBy: optionalLiteral(entries, 'distinctBy', stringLiteral, `${file} ${id}`),
            });
          }
        }
      }
    }
  }
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  return { tools: tools.sort(byId), actions: actions.sort(byId) };
}
