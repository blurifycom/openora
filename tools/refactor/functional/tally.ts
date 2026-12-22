import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Outcome } from './convert.js';

const RULES = ['no-class', 'no-let', 'no-array-mutation', 'no-property-assignment'] as const;

type Rule = (typeof RULES)[number];
export type Hit = { rule: Rule; path: string };
export type Row = {
  module: string;
  cells: Record<Rule, { hits: number; converted: number }>;
  renames: number;
};

const SOURCE = 'packages/core/src/';

function moduleOf(path: string, hasPlugin: (path: string) => boolean): string {
  const nearest = (dir: string): string | undefined => {
    if (!dir.startsWith(SOURCE)) {
      return undefined;
    }
    return hasPlugin(join(dir, 'plugin.ts')) ? dir : nearest(dirname(dir));
  };
  const home = nearest(dirname(path))?.slice(SOURCE.length);
  return home ?? path.slice(SOURCE.length).split('/').slice(0, -1).slice(0, 2).join('/');
}

export function hitsOf(violations: ReadonlyMap<string, ReadonlySet<string>>): Hit[] {
  return RULES.flatMap((rule) =>
    [...(violations.get(rule) ?? [])].map((key) => ({
      rule,
      path: key.slice(0, key.indexOf(':')),
    })),
  );
}

export function rowsOf(
  hits: readonly Hit[],
  outcomes: readonly Outcome[],
  hasPlugin: (path: string) => boolean = existsSync,
): Row[] {
  const home = (path: string) => moduleOf(path, hasPlugin);
  const modules = [...new Set(hits.map(({ path }) => home(path)))].sort();
  return modules.map((module) => {
    const isHere = ({ path }: { path: string }) => home(path) === module;
    const here = outcomes.filter(isHere);
    const cell = (rule: Rule) => ({
      hits: hits.filter((hit) => hit.rule === rule && isHere(hit)).length,
      converted: here.filter((item) => item.rule === rule && !item.refusal).length,
    });
    return {
      module: module || 'src',
      cells: Object.fromEntries(RULES.map((rule) => [rule, cell(rule)])) as Row['cells'],
      renames: here.filter((item) => item.refusal?.includes('--rename')).length,
    };
  });
}

function totalOf(rows: readonly Row[]): Row {
  const sum = (pick: (row: Row) => number) => rows.reduce((total, row) => total + pick(row), 0);
  const cell = (rule: Rule) => ({
    hits: sum((row) => row.cells[rule].hits),
    converted: sum((row) => row.cells[rule].converted),
  });
  return {
    module: 'total',
    cells: Object.fromEntries(RULES.map((rule) => [rule, cell(rule)])) as Row['cells'],
    renames: sum((row) => row.renames),
  };
}

export function tableOf(rows: readonly Row[]) {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  const body = [...rows, totalOf(rows)].map(({ cells, module, renames }) => {
    const counts = RULES.map((rule) => cells[rule]);
    const left = counts.reduce((sum, { converted, hits }) => sum + hits - converted, 0);
    return line([
      module,
      ...counts.map(({ converted, hits }) =>
        converted > 0 ? `${hits} (${converted})` : `${hits}`,
      ),
      `${renames}`,
      `${left}`,
    ]);
  });
  const head = ['module', ...RULES, 'needs a rename', 'left by hand'];
  return [line(head), line(head.map(() => '---')), ...body].join('\n');
}
