import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RULES } from './risk-rules.mjs';

const PLACEHOLDER =
  /^(?:(?:n\/?a|tbd|todo)(?![a-z0-9]).*|[-*+]+|<\/?(?:details|summary)\b[^>]*>)?$/is;

const headingKey = (heading) =>
  heading
    .replace(/^#+\s*/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

export function parseSections(body) {
  const text = body.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const sections = new Map();
  let current = null;
  let fence = null;
  for (const line of text.split('\n')) {
    const fenceMark = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMark) {
      if (!fence) {
        fence = fenceMark[1][0];
      } else if (fenceMark[1][0] === fence) {
        fence = null;
      }
    }
    if (!fence && /^##\s+\S/.test(line) && !line.startsWith('###')) {
      current = headingKey(line);
      if (!sections.has(current)) {
        sections.set(current, []);
      }
      continue;
    }
    if (current) {
      sections.get(current).push(line);
    }
  }
  return sections;
}

export function hasContent(lines) {
  return lines.some((line) => {
    const trimmed = line.trim();
    if (trimmed === '' || /^#{3,}\s/.test(trimmed)) {
      return false;
    }
    const bare = trimmed
      .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^\[[ xX]?\]\s*/, '')
      .replace(/[*_`]/g, '')
      .trim();
    return !PLACEHOLDER.test(bare);
  });
}

function hintFor(heading) {
  return (
    RULES.alwaysHints[heading] ??
    RULES.sections.find((section) => section.heading === heading)?.hint ??
    'Fill in this section.'
  );
}

export function requiredHeadings(result, labels = []) {
  const goalOnly = result.risk?.some(
    (entry) => entry.label === 'risk:low' && RULES.lowOnlyGoal.includes(entry.rule),
  );
  const present = new Set([...(result.labels ?? []), ...labels]);
  if (
    goalOnly &&
    ![...present].some((label) => label.startsWith('risk:') && label !== 'risk:low')
  ) {
    return ['## Goal'];
  }
  const required = [...(result.always ?? RULES.always)];
  for (const section of result.sections ?? []) {
    required.push(section.heading);
  }
  for (const rule of RULES.sections) {
    const byLabel = rule.byLabel && present.has(rule.byLabel);
    const byRisk = rule.fromLabels?.some((label) => present.has(label));
    if (rule.heading && (byLabel || byRisk)) {
      required.push(rule.heading);
    }
  }
  return [...new Set(required)];
}

function checkHeadings(body, headings) {
  const sections = parseSections(body);
  const problems = [];
  for (const heading of headings) {
    const lines = sections.get(headingKey(heading));
    if (!lines) {
      problems.push({ heading, problem: 'missing', hint: hintFor(heading) });
    } else if (!hasContent(lines)) {
      problems.push({ heading, problem: 'empty', hint: hintFor(heading) });
    }
  }
  return problems;
}

export function checkDescription(body, result, labels = []) {
  return checkHeadings(body, requiredHeadings(result, labels));
}

export function formatProblems(problems) {
  if (problems.length === 0) {
    return 'description-check: every required section has content.\n';
  }
  const lines = [
    `description-check: ${problems.length} section(s) need content. Rules: ${RULES.docLink}`,
    ...problems.map(({ heading, problem, hint }) => `- ${problem} ${heading}: ${hint}`),
  ];
  return `${lines.join('\n')}\n`;
}

function readLabels(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error('--labels must hold a JSON array');
  }
  return parsed.map((label) => (typeof label === 'string' ? label : label?.name)).filter(Boolean);
}

function parseRequired(value) {
  const headings = value
    .split(',')
    .map((heading) => heading.trim())
    .filter(Boolean);
  if (headings.length === 0 || headings.some((heading) => !/^##\s+\S/.test(heading))) {
    throw new Error('--required takes comma-separated "## Heading" names');
  }
  return headings;
}

function main(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (
      !['--classify', '--body', '--labels', '--required'].includes(flag) ||
      argv[index + 1] === undefined
    ) {
      process.stderr.write(
        'usage: description-check.mjs (--classify <json file> | --required <heading,...>) --body <file> [--labels <json file>]\n',
      );
      return 2;
    }
    options[flag.slice(2)] = argv[index + 1];
  }
  if (options.required && (options.classify || options.labels)) {
    process.stderr.write('description-check: --required replaces --classify and --labels\n');
    return 2;
  }
  if (!options.body || (!options.classify && !options.required)) {
    process.stderr.write('description-check: --body and --classify or --required are required\n');
    return 2;
  }
  let problems;
  try {
    const body = readFileSync(options.body, 'utf8');
    problems = options.required
      ? checkHeadings(body, parseRequired(options.required))
      : checkDescription(
          body,
          JSON.parse(readFileSync(options.classify, 'utf8')),
          options.labels ? readLabels(options.labels) : [],
        );
  } catch (error) {
    process.stderr.write(`description-check: ${error.message}\n`);
    return 2;
  }
  process.stdout.write(formatProblems(problems));
  return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
