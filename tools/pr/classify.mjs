import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MIGRATION_RULES, lintMigration } from './migration-lint.mjs';
import { RULES } from './risk-rules.mjs';

const MIGRATION_GLOB = 'packages/core/src/**/drizzle/migrations/*.sql';
const RISK_ORDER = ['risk:money', 'risk:compliance', 'risk:auth', 'risk:sealed', 'risk:shared'];

function globSource(glob) {
  let source = '';
  let index = 0;
  while (index < glob.length) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      const slashAfter = glob[index + 2] === '/';
      const slashBefore = index === 0 || glob[index - 1] === '/';
      if (slashBefore && slashAfter) {
        source += '(?:.*/)?';
        index += 3;
        continue;
      }
      if (slashBefore && index + 2 === glob.length) {
        source = source.endsWith('/') ? `${source.slice(0, -1)}(?:/.*)?` : `${source}.*`;
        index += 2;
        continue;
      }
      source += '.*';
      index += 2;
      continue;
    }
    if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '{') {
      let depth = 1;
      let cursor = index + 1;
      while (cursor < glob.length && depth > 0) {
        depth += glob[cursor] === '{' ? 1 : glob[cursor] === '}' ? -1 : 0;
        cursor += 1;
      }
      const inner = glob.slice(index + 1, cursor - 1);
      const options = [];
      let level = 0;
      let current = '';
      for (const part of inner) {
        if (part === ',' && level === 0) {
          options.push(current);
          current = '';
          continue;
        }
        level += part === '{' ? 1 : part === '}' ? -1 : 0;
        current += part;
      }
      options.push(current);
      source += `(?:${options.map(globSource).join('|')})`;
      index = cursor;
      continue;
    } else {
      source += char.replace(/[.+^$()|[\]\\]/g, '\\$&');
    }
    index += 1;
  }
  return source;
}

const globCache = new Map();
export function globToRegExp(glob) {
  if (!globCache.has(glob)) {
    globCache.set(glob, new RegExp(`^${globSource(glob)}$`));
  }
  return globCache.get(glob);
}

const anyGlob = (globs, path) => (globs ?? []).some((glob) => globToRegExp(glob).test(path));
const words = (path) => path.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const anyPattern = (patterns, path) =>
  (patterns ?? []).some((pattern) => {
    const expression = new RegExp(pattern, 'i');
    return expression.test(path) || expression.test(words(path));
  });
const pathMatches = (rule, path) =>
  (anyGlob(rule.include, path) || anyPattern(rule.paths, path)) && !anyGlob(rule.exclude, path);

function changedLines(patch) {
  return (patch ?? '')
    .split('\n')
    .filter((line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---) /.test(line))
    .map((line) => line.slice(1));
}

function enumChanged(file) {
  if (!file.patch) {
    return false;
  }
  const enumOpen = /\b(?:pgEnum|z\.enum)\(/;
  const named = /status|state/i;
  if (file.filename.endsWith('.sql')) {
    return changedLines(file.patch).some(
      (line) => /\bADD VALUE\b|\bAS ENUM\b|\bRENAME VALUE\b/i.test(line) && named.test(line),
    );
  }
  let current = null;
  for (const line of file.patch.split('\n')) {
    if (line.startsWith('@@')) {
      const header = /^@@[^@]*@@(.*)$/.exec(line);
      current = header && enumOpen.test(header[1]) ? header[1] : null;
      continue;
    }
    const content = line.slice(1);
    const changed = line.startsWith('+') || line.startsWith('-');
    if (enumOpen.test(content)) {
      current = content;
    }
    if (changed && current && named.test(current)) {
      const isValue = /^\s*['"][\w.:-]+['"],?\s*(?:\]\)?.*)?$/.test(content);
      if (isValue || enumOpen.test(content)) {
        return true;
      }
    }
    if (current && /\]/.test(content) && !enumOpen.test(content)) {
      current = null;
    }
  }
  return false;
}

function removedExport(file) {
  const keyOf = (line) => /^\s*"(\.[^"]*)"\s*:/.exec(line)?.[1];
  const lines = (file.patch ?? '').split('\n');
  const added = new Set(
    lines.filter((line) => line.startsWith('+')).map((line) => keyOf(line.slice(1))),
  );
  return lines
    .filter((line) => line.startsWith('-') && !line.startsWith('---'))
    .map((line) => keyOf(line.slice(1)))
    .some((key) => key && !added.has(key));
}

function fileMatches(rule, file, path) {
  if (!pathMatches(rule, path)) {
    return false;
  }
  if (rule.patch) {
    return changedLines(file.patch).some((line) => rule.patch.test(line));
  }
  if (rule.enumChange) {
    return enumChanged(file);
  }
  if (rule.removedExport) {
    return removedExport(file);
  }
  return true;
}

const pathsOf = (file) => [
  ...new Set([file.filename, file.previous_filename].filter((path) => typeof path === 'string')),
];

function migrationSql(file, readHead) {
  if (file.status === 'removed') {
    return { error: 'migration file removed' };
  }
  if (readHead) {
    try {
      return { sql: readHead(file.filename) };
    } catch {
      return { error: 'migration file could not be read at head' };
    }
  }
  if (typeof file.patch !== 'string') {
    return { error: 'patch not available for this file' };
  }
  return {
    sql: file.patch
      .split('\n')
      .filter((line) => line.startsWith('+') && !line.startsWith('+++ '))
      .map((line) => line.slice(1))
      .join('\n'),
  };
}

function untriagedResult(reason, base = emptyResult()) {
  const labels = [
    ...new Set([...base.labels.filter((label) => label !== 'risk:low'), 'untriaged']),
  ];
  return {
    ...base,
    labels,
    risk: [
      ...base.risk.filter((entry) => entry.label !== 'risk:low'),
      { label: 'untriaged', rule: 'input-error', reason, files: [] },
    ],
  };
}

function emptyResult() {
  return {
    version: RULES.version,
    labels: [],
    risk: [],
    sections: [],
    always: [...RULES.always],
    migrations: [],
    untriaged: [],
    requiredSemver: { level: 'patch', reasons: [] },
  };
}

const SEMVER_RANK = { patch: 0, minor: 1, major: 2 };

export function requiredSemverFor(files, sections, migrations) {
  const reasons = new Map();
  const add = (level, rule, paths) => {
    if (paths.length === 0) {
      return;
    }
    const key = `${level}:${rule}`;
    const entry = reasons.get(key) ?? { level, rule, files: new Set() };
    paths.forEach((path) => entry.files.add(path));
    reasons.set(key, entry);
  };
  const sectionFiles = (id) => sections.find((section) => section.id === id)?.files ?? [];
  add('major', 'removed-export', sectionFiles('breaking'));
  for (const entry of migrations) {
    for (const flag of entry.flags) {
      if (RULES.semver.majorMigrationRules.includes(flag.rule)) {
        add('major', flag.rule, [entry.file]);
      }
    }
  }
  add(
    'minor',
    'migration',
    migrations.map((entry) => entry.file),
  );
  for (const id of RULES.semver.minorSections) {
    add('minor', id, sectionFiles(id));
  }
  add(
    'minor',
    'adapter-port',
    files.flatMap(pathsOf).filter((path) => anyGlob(RULES.semver.minorPaths, path)),
  );
  const orderedReasons = [...reasons.values()].map((entry) => ({
    level: entry.level,
    rule: entry.rule,
    files: [...entry.files].sort(),
  }));
  const level = orderedReasons.reduce(
    (top, reason) => (SEMVER_RANK[reason.level] > SEMVER_RANK[top] ? reason.level : top),
    'patch',
  );
  return { level, reasons: orderedReasons };
}

export function classify(files, { readHead, expectedCount } = {}) {
  if (!Array.isArray(files) || files.length === 0) {
    return untriagedResult('no changed files were provided');
  }
  const riskHits = new Map();
  const unmatched = [];
  const lowKinds = new Set();
  let allLow = true;
  for (const file of files) {
    for (const path of pathsOf(file)) {
      let matched = false;
      for (const rule of RULES.risk) {
        if (fileMatches(rule, file, path)) {
          matched = true;
          const hit = riskHits.get(rule.id) ?? {
            label: rule.label,
            rule: rule.id,
            files: new Set(),
          };
          hit.files.add(path);
          riskHits.set(rule.id, hit);
        }
      }
      const low = RULES.low.find((rule) => pathMatches(rule, path));
      if (low) {
        lowKinds.add(low.id);
      } else {
        allLow = false;
      }
      if (!matched && !low) {
        unmatched.push(path);
      }
    }
  }

  const risk = [...riskHits.values()]
    .map((hit) => ({ label: hit.label, rule: hit.rule, files: [...hit.files].sort() }))
    .sort((a, b) => RISK_ORDER.indexOf(a.label) - RISK_ORDER.indexOf(b.label));
  const coreUnmatched = unmatched.filter((path) => globToRegExp(RULES.core).test(path));
  if (allLow && risk.length === 0) {
    const rule =
      lowKinds.size === 1
        ? { docs: 'docs-only', tests: 'tests-only', deps: 'deps-only' }[[...lowKinds][0]]
        : 'low-mixed';
    risk.push({ label: 'risk:low', rule, files: files.flatMap(pathsOf).sort() });
  } else if (coreUnmatched.length > 0) {
    risk.push({
      label: 'untriaged',
      rule: 'unmatched-core-path',
      files: [...coreUnmatched].sort(),
    });
  } else if (risk.length === 0) {
    risk.push({ label: 'untriaged', rule: 'no-risk-rule', files: [...unmatched].sort() });
  }

  const sectionFiles = new Map();
  const addSection = (id, path) => {
    const set = sectionFiles.get(id) ?? new Set();
    if (path) {
      set.add(path);
    }
    sectionFiles.set(id, set);
  };
  for (const file of files) {
    for (const path of pathsOf(file)) {
      for (const rule of RULES.sections) {
        if (rule.include && fileMatches(rule, file, path)) {
          addSection(rule.section ?? rule.id, path);
        }
      }
    }
  }
  const riskLabels = new Set(risk.map((entry) => entry.label));
  for (const rule of RULES.sections) {
    if (rule.fromLabels?.some((label) => riskLabels.has(label))) {
      for (const entry of risk.filter((item) => rule.fromLabels.includes(item.label))) {
        for (const path of entry.files) {
          addSection(rule.id, path);
        }
      }
    }
    if (rule.sameAs && sectionFiles.has(rule.sameAs)) {
      for (const path of sectionFiles.get(rule.sameAs)) {
        addSection(rule.id, path);
      }
    }
  }
  const sections = RULES.sections
    .filter((rule) => rule.heading && sectionFiles.has(rule.id))
    .map((rule) => ({
      id: rule.id,
      heading: rule.heading,
      files: [...sectionFiles.get(rule.id)].sort(),
    }));

  const migrations = files
    .filter((file) => globToRegExp(MIGRATION_GLOB).test(file.filename))
    .map((file) => {
      const source = migrationSql(file, readHead);
      const flags = source.error
        ? [{ rule: 'unparseable', line: 0, statement: source.error }]
        : lintMigration(source.sql);
      return { file: file.filename, flags };
    });

  const labels = [...new Set(risk.map((entry) => entry.label))];
  for (const section of sections) {
    const rule = RULES.sections.find((item) => item.id === section.id);
    if (rule.label) {
      labels.push(rule.label);
    }
  }
  if (migrations.some((entry) => entry.flags.length > 0)) {
    labels.push(RULES.migrationLabels.dangerous);
  }

  const result = {
    version: RULES.version,
    labels: [...new Set(labels)],
    risk,
    sections,
    always: [...RULES.always],
    migrations,
    untriaged: [...new Set(unmatched)].sort(),
    requiredSemver: requiredSemverFor(files, sections, migrations),
  };
  const limit = RULES.maxApiFiles;
  if (typeof expectedCount === 'number' && files.length < expectedCount) {
    return untriagedResult(`file list has ${files.length} of ${expectedCount} files`, result);
  }
  if (!readHead && files.length >= limit) {
    return untriagedResult(`file list reached the API limit of ${limit} files`, result);
  }
  return result;
}

function parseNameStatus(output) {
  const tokens = output.split('\0').filter((token) => token !== '');
  const files = [];
  for (let index = 0; index < tokens.length;) {
    const code = tokens[index];
    const kind = code[0];
    if (kind === 'R' || kind === 'C') {
      files.push({
        status: kind === 'R' ? 'renamed' : 'copied',
        previous_filename: tokens[index + 1],
        filename: tokens[index + 2],
      });
      index += 3;
      continue;
    }
    const status = { A: 'added', D: 'removed', M: 'modified', T: 'changed' }[kind] ?? 'modified';
    files.push({ status, filename: tokens[index + 1] });
    index += 2;
  }
  return files;
}

function parsePatches(output) {
  const patches = new Map();
  for (const chunk of output.split(/^diff --git /m).slice(1)) {
    const lines = chunk.split('\n');
    const plus = lines.find((line) => line.startsWith('+++ '));
    const minus = lines.find((line) => line.startsWith('--- '));
    const renameTo = lines.find((line) => line.startsWith('rename to '));
    let path = null;
    if (plus && plus !== '+++ /dev/null') {
      path = plus.slice(6);
    } else if (minus && minus !== '--- /dev/null') {
      path = minus.slice(6);
    } else if (renameTo) {
      path = renameTo.slice('rename to '.length);
    }
    const start = lines.findIndex((line) => line.startsWith('@@'));
    if (path) {
      patches.set(path, start === -1 ? '' : lines.slice(start).join('\n'));
    }
  }
  return patches;
}

export function filesFromGit(base, head, cwd = process.cwd()) {
  const git = (args) =>
    execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 1024,
    });
  const range = `${base}...${head}`;
  const files = parseNameStatus(git(['diff', '--name-status', '-M', '-z', range]));
  const patches = parsePatches(
    git([
      'diff',
      '-U0',
      '-M',
      '--no-color',
      '--no-ext-diff',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      range,
    ]),
  );
  for (const file of files) {
    const patch = patches.get(file.filename);
    if (patch !== undefined) {
      file.patch = patch;
    }
  }
  return { files, readHead: (path) => git(['show', `${head}:${path}`]) };
}

export function filesFromApi(json) {
  const parsed = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    throw new Error('--files must hold a JSON array');
  }
  const files = parsed.every(Array.isArray) && parsed.length > 0 ? parsed.flat() : parsed;
  for (const file of files) {
    if (!file || typeof file.filename !== 'string' || typeof file.status !== 'string') {
      throw new Error('every file needs a string filename and status');
    }
  }
  return files;
}

const code = (text) =>
  `\`${String(text)
    .replace(/[`\r\n]/g, ' ')
    .replace(/\|/g, '\\|')}\``;

function fileList(files, max = 10) {
  const shown = files.slice(0, max).map(code).join(', ');
  return files.length > max ? `${shown} and ${files.length - max} more` : shown;
}

export function toMarkdown(result, { headSha } = {}) {
  const lines = ['### PR triage', ''];
  if (headSha) {
    lines.push(`Head: ${code(headSha)}`, '');
  }
  lines.push(`Labels: ${result.labels.map(code).join(' ') || 'none'}`, '');
  lines.push(`Required semver: ${code(result.requiredSemver?.level ?? 'patch')}`);
  for (const reason of result.requiredSemver?.reasons ?? []) {
    lines.push(`- ${code(reason.level)} from ${code(reason.rule)}: ${fileList(reason.files, 3)}`);
  }
  lines.push('');
  lines.push('| Label | Rule | Files |', '| --- | --- | --- |');
  for (const entry of result.risk) {
    const files = entry.reason ? code(entry.reason) : fileList(entry.files);
    lines.push(`| ${code(entry.label)} | ${code(entry.rule)} | ${files || 'none'} |`);
  }
  lines.push('', 'Required sections:', '');
  for (const heading of result.always) {
    lines.push(`- ${heading.replace(/^## /, '')}`);
  }
  for (const section of result.sections) {
    lines.push(
      `- ${section.heading.replace(/^## /, '')}, triggered by ${fileList(section.files, 3)}`,
    );
  }
  const flagged = result.migrations.filter((entry) => entry.flags.length > 0);
  if (result.migrations.length > 0) {
    lines.push('', `Migrations: ${result.migrations.length} changed, ${flagged.length} flagged.`);
  }
  if (flagged.length > 0) {
    lines.push('', '| File | Line | Rule | Why | Statement |', '| --- | --- | --- | --- | --- |');
    for (const entry of flagged) {
      for (const flag of entry.flags) {
        lines.push(
          `| ${code(entry.file)} | ${flag.line} | ${code(flag.rule)} | ${MIGRATION_RULES[flag.rule]} | ${code(flag.statement.slice(0, 120))} |`,
        );
      }
    }
  }
  if (result.untriaged.length > 0) {
    lines.push('', `Paths no rule matched: ${fileList(result.untriaged, 20)}`);
  }
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--markdown') {
      options.markdown = true;
    } else if (
      ['--base', '--head', '--head-sha', '--files', '--error', '--expected-count'].includes(arg)
    ) {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(`${arg} needs a value`);
      }
      options[arg.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return options;
}

function emit(result, { markdown, 'head-sha': headSha } = {}) {
  process.stdout.write(
    markdown ? toMarkdown(result, { headSha }) : `${JSON.stringify(result, null, 2)}\n`,
  );
}

function main(argv) {
  let options = {};
  try {
    options = parseArgs(argv);
    if (options.error !== undefined) {
      emit(untriagedResult(options.error), options);
      return 0;
    }
    let expectedCount;
    if (options['expected-count'] !== undefined) {
      expectedCount = Number(options['expected-count']);
      if (!Number.isInteger(expectedCount) || expectedCount < 0) {
        throw new Error('--expected-count must be a whole number');
      }
    }
    let result;
    if (options.files !== undefined) {
      result = classify(filesFromApi(readFileSync(options.files, 'utf8')), { expectedCount });
    } else if (options.base && options.head) {
      const { files, readHead } = filesFromGit(options.base, options.head);
      result = classify(files, { readHead, expectedCount });
    } else {
      throw new Error('pass --files <json> or --base <ref> --head <ref>');
    }
    emit(result, options);
    return 0;
  } catch (error) {
    process.stderr.write(`classify: ${error.message}\n`);
    emit(untriagedResult(`bad input: ${error.message}`), options);
    return 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
