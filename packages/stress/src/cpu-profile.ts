import { readFileSync } from 'node:fs';

type ProfileNode = {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
};
type CpuProfile = { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] };

const TOP_ENTRIES = 30;
const MICROS_PER_MS = 1000;

const [file] = process.argv.slice(2);
if (!file) {
  throw new Error('usage: node src/cpu-profile.ts <file.cpuprofile>');
}
const { nodes, samples, timeDeltas }: CpuProfile = JSON.parse(readFileSync(file, 'utf8'));

const selfTime = samples.reduce(
  (times, id, index) => times.set(id, (times.get(id) ?? 0) + (timeDeltas[index] ?? 0)),
  new Map<number, number>(),
);
const byId = new Map(nodes.map((node) => [node.id, node]));
const parentOf = new Map(nodes.flatMap(({ id, children = [] }) => children.map((c) => [c, id])));

const nameOf = ({ callFrame: { functionName, url, lineNumber } }: ProfileNode): string =>
  `${functionName || '(anonymous)'} ${url.split('/').slice(-3).join('/')}:${lineNumber + 1}`;

const packageOf = ({ callFrame: { url } }: ProfileNode): string =>
  /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(url)?.[1] ??
  /(packages\/core\/dist\/[^/]+\/[^/]+)/.exec(url)?.[1] ??
  (url || '(runtime)');

function ancestry(id: number): ProfileNode[] {
  const node = byId.get(id);
  const parent = parentOf.get(id);
  return node ? [node, ...(parent === undefined ? [] : ancestry(parent))] : [];
}

function totals(keysOf: (id: number) => string[]): [string, number][] {
  const summed = [...selfTime].reduce((times, [id, micros]) => {
    for (const key of new Set(keysOf(id))) {
      times.set(key, (times.get(key) ?? 0) + micros);
    }
    return times;
  }, new Map<string, number>());
  return [...summed].toSorted(([, a], [, b]) => b - a).slice(0, TOP_ENTRIES);
}

const print = (title: string, entries: [string, number][]) =>
  process.stdout.write(
    `\n${title}\n${entries.map(([name, micros]) => `${(micros / MICROS_PER_MS).toFixed(0).padStart(8)} ms  ${name}`).join('\n')}\n`,
  );

const self = (id: number) => {
  const node = byId.get(id);
  return node ? [node] : [];
};
print(
  'self time by package',
  totals((id) => self(id).map(packageOf)),
);
print(
  'self time by function',
  totals((id) => self(id).map(nameOf)),
);
print(
  'total time by core function',
  totals((id) =>
    ancestry(id)
      .filter((n) => packageOf(n).startsWith('packages/core'))
      .map(nameOf),
  ),
);
