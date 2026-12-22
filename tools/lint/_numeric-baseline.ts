import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Offence, fileSymbol, movedFlag, planMoves } from './_moved.js';

export type Baseline = Record<string, Record<string, number>>;

type Gate = {
  label: string;
  root: string;
  baselineFile: string;
  current: Baseline;
  flags: string[];
  advice: (rule: string) => string;
};

type Failure = { isGrowth: boolean; text: string };

const ruleOfKey = (key: string) => key.split(':')[0];

const symbolOfKey = (file: string, key: string) =>
  key.includes(':') ? key.slice(key.indexOf(':') + 1) : fileSymbol(file);

const entriesOf = (baseline: Baseline) =>
  Object.entries(baseline).flatMap(([file, entries]) =>
    Object.entries(entries).map(([key, value]) => ({ file, key, value })),
  );

const missingFrom = (baseline: Baseline, other: Baseline): (Offence & { key: string })[] =>
  entriesOf(baseline)
    .filter(({ file, key }) => other[file]?.[key] === undefined)
    .map((entry) => ({
      ...entry,
      rule: ruleOfKey(entry.key),
      symbol: symbolOfKey(entry.file, entry.key),
    }));

export function sortBaseline(baseline: Baseline): Baseline {
  return Object.fromEntries(
    Object.keys(baseline)
      .sort()
      .map((file) => [
        file,
        Object.fromEntries(
          Object.entries(baseline[file] ?? {}).sort(([a], [b]) => a.localeCompare(b)),
        ),
      ])
      .filter(([, entries]) => Object.keys(entries).length > 0),
  );
}

function compare({ baselineFile, current, advice }: Gate, baseline: Baseline): Failure[] {
  return [
    ...missingFrom(current, baseline).map(({ file, key, rule, value }) => ({
      isGrowth: true,
      text: `new offender ${file} ${key} = ${value}; ${advice(rule)}`,
    })),
    ...entriesOf(current)
      .filter(({ file, key, value }) => value > (baseline[file]?.[key] ?? value))
      .map(({ file, key, value }) => ({
        isGrowth: true,
        text: `${file} ${key} grew from ${baseline[file]?.[key]} to ${value}; ${advice(ruleOfKey(key))}`,
      })),
    ...missingFrom(baseline, current).map(({ file, key }) => ({
      isGrowth: false,
      text: `stale entry ${file} ${key} is fixed; delete it from ${baselineFile}`,
    })),
  ];
}

function moveRecords({ root, current, flags }: Gate, baseline: Baseline) {
  const fresh = missingFrom(current, baseline);
  const stale = missingFrom(baseline, current);
  const { moves, problems } = planMoves(root, stale, fresh, movedFlag(flags).renames);
  const moved = structuredClone(baseline);
  for (const { from, to } of moves) {
    delete moved[from.file][keyOf(from)];
    (moved[to.file] ??= {})[keyOf(to)] = to.value;
  }
  return { moved: sortBaseline(moved), count: moves.length, problems };
}

const keyOf = ({ file, rule, symbol }: Offence) =>
  symbol === fileSymbol(file) ? rule : `${rule}:${symbol}`;

export function enforceBaseline(gate: Gate): void {
  const { label, root, baselineFile, current, flags } = gate;
  const path = join(root, baselineFile);
  const recorded: Baseline = existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Baseline)
    : {};
  const write = (baseline: Baseline) =>
    writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
  const fail = (texts: string[], summary: string) => {
    for (const text of texts) {
      console.error(`[${label}] ${text}`);
    }
    console.error(`[${label}] ${summary}`);
    process.exitCode = 1;
  };

  if (flags.includes('--update')) {
    const growth = compare(gate, recorded).filter(({ isGrowth }) => isGrowth);
    if (growth.length > 0 && !flags.includes('--accept-growth')) {
      fail(
        growth.map(({ text }) => text),
        '--update only lowers or drops entries. Fix the code, or pass --accept-growth to record the growth on purpose.',
      );
      return;
    }
    write(current);
    console.log(`[${label}] baseline rewritten: ${entriesOf(current).length} entries`);
    return;
  }

  let baseline = recorded;
  const problems: string[] = [];
  if (movedFlag(flags).isMoved) {
    const result = moveRecords(gate, recorded);
    write(result.moved);
    console.log(`[${label}] moved ${result.count} baseline record(s)`);
    baseline = result.moved;
    problems.push(...result.problems);
  }
  problems.push(...compare(gate, baseline).map(({ text }) => text));
  if (problems.length > 0) {
    fail(
      problems,
      `${problems.length} failure(s). Moved code keeps its record with --moved; docs/standards/enforcement.md explains the baselines.`,
    );
    return;
  }
  console.log(`[${label}] ok: ${entriesOf(current).length} baselined offenders, none new or grown`);
}
