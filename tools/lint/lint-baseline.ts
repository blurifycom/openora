#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BASELINE_FILE, BASELINE_FILE_ENV, currentViolations } from './_baseline.mjs';
import { type Offence, movedFlag, planMoves } from './_moved.js';

const args = process.argv.slice(2);
const rootFlag = args.indexOf('--root');
const repoRoot = resolve(
  rootFlag === -1 ? resolve(import.meta.dirname, '../..') : (args[rootFlag + 1] ?? '.'),
);
const baselinePath = process.env[BASELINE_FILE_ENV] ?? BASELINE_FILE;

const idOf = (rule: string, key: string) => `${rule} ${key}`;

function offenceOf(id: string): Offence {
  const [rule] = id.split(' ', 1);
  const key = id.slice(rule.length + 1);
  const separator = key.indexOf(':');
  return { rule, file: key.slice(0, separator), symbol: key.slice(separator + 1), value: 1 };
}

const idOfOffence = ({ rule, file, symbol }: Offence) => idOf(rule, `${file}:${symbol}`);

function write(rules: string[], ids: Set<string>): void {
  const lists = Object.fromEntries(rules.sort().map((rule) => [rule, [] as string[]]));
  for (const id of [...ids].sort()) {
    const [rule] = id.split(' ', 1);
    lists[rule].push(id.slice(rule.length + 1));
  }
  writeFileSync(baselinePath, `${JSON.stringify(lists, null, 2)}\n`);
  execFileSync('pnpm', ['exec', 'oxfmt', baselinePath], { stdio: 'pipe' });
}

function main(): void {
  const recorded = JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, string[]>;
  const violations: Map<string, Set<string>> = currentViolations(repoRoot);
  const rules = [...new Set([...Object.keys(recorded), ...violations.keys()])];
  const baseline = new Set(
    Object.entries(recorded).flatMap(([rule, keys]) => keys.map((key) => idOf(rule, key))),
  );
  const current = new Set(
    [...violations].flatMap(([rule, keys]) => [...keys].map((key) => idOf(rule, key))).sort(),
  );
  const problems: string[] = [];

  const { isMoved, renames } = movedFlag(args);
  if (isMoved) {
    const plan = planMoves(
      repoRoot,
      [...baseline].filter((id) => !current.has(id)).map(offenceOf),
      [...current].filter((id) => !baseline.has(id)).map(offenceOf),
      renames,
    );
    for (const { from, to } of plan.moves) {
      baseline.delete(idOfOffence(from));
      baseline.add(idOfOffence(to));
    }
    write(rules, baseline);
    console.log(`[lint-baseline] moved ${plan.moves.length} baseline record(s)`);
    problems.push(...plan.problems);
  }

  const fresh = [...current].filter((id) => !baseline.has(id));
  if (args.includes('--update') && (fresh.length === 0 || args.includes('--accept-growth'))) {
    write(rules, current);
    console.log(`[lint-baseline] baseline rewritten: ${current.size} entries`);
    return;
  }
  problems.push(...fresh.map((id) => `new offender ${id}`));
  if (!args.includes('--update')) {
    problems.push(
      ...[...baseline].filter((id) => !current.has(id)).map((id) => `stale entry ${id}`),
    );
  }
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`[lint-baseline] ${problem}`);
    }
    console.error(
      `[lint-baseline] ${problems.length} failure(s). Fix the code, move a record with --moved, drop stale ones with --update, or record growth on purpose with --update --accept-growth.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`[lint-baseline] ok: ${baseline.size} entries`);
}

main();
