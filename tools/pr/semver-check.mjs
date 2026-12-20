import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hasContent, parseSections } from './description-check.mjs';

export const SEMVER_LABELS = ['semver:patch', 'semver:minor', 'semver:major'];
const RANK = { patch: 0, minor: 1, major: 2 };
const BREAKING_HEADING = 'breaking change';
const SOURCE_DOC = 'docs/standards/pr-description.md';

const levelOf = (label) => label.slice('semver:'.length);

function filesText(files) {
  if (files.length === 0) {
    return '';
  }
  const shown = files
    .slice(0, 3)
    .map((file) => `\`${file}\``)
    .join(', ');
  return files.length > 3 ? `${shown} and ${files.length - 3} more` : shown;
}

function reasonsAt(reasons, level) {
  return reasons
    .filter((reason) => reason.level === level)
    .map((reason) => {
      const files = filesText(reason.files);
      return files ? `${reason.rule} in ${files}` : reason.rule;
    })
    .join('; ');
}

const inputErrorOf = (result) => (result.risk ?? []).find((entry) => entry.rule === 'input-error');

function requiredLevel(result, labels) {
  const reasons = [...(result.requiredSemver?.reasons ?? [])];
  if (labels.includes('breaking')) {
    reasons.push({ level: 'major', rule: 'breaking label', files: [] });
  }
  const required = reasons.reduce(
    (top, reason) => (RANK[reason.level] > RANK[top] ? reason.level : top),
    'patch',
  );
  return { required, reasons };
}

export function resolveSemverLabels(result, labels = []) {
  if (inputErrorOf(result)) {
    return { add: [], remove: [] };
  }
  const { required } = requiredLevel(result, labels);
  const declared = labels.filter((label) => SEMVER_LABELS.includes(label));
  const target = declared
    .map(levelOf)
    .reduce((top, level) => (RANK[level] > RANK[top] ? level : top), required);
  const label = `semver:${target}`;
  return {
    add: declared.includes(label) ? [] : [label],
    remove: declared.filter((existing) => existing !== label),
  };
}

export function checkSemver(result, { labels = [], body = '' } = {}) {
  const inputError = inputErrorOf(result);
  if (inputError) {
    return {
      required: null,
      declared: [],
      problems: [`cannot compute the required semver: ${inputError.reason}`],
    };
  }
  const { required, reasons } = requiredLevel(result, labels);
  const declared = labels.filter((label) => SEMVER_LABELS.includes(label));
  const problems = [];
  if (declared.length === 0) {
    problems.push(
      `add one label of ${SEMVER_LABELS.join(', ')}. This change requires semver:${required}: ${reasonsAt(reasons, required) || 'no breaking or additive surface'}. See ${SOURCE_DOC}.`,
    );
  } else if (declared.length > 1) {
    problems.push(`keep one semver label, found ${declared.join(', ')}.`);
  } else if (RANK[levelOf(declared[0])] < RANK[required]) {
    problems.push(
      `${declared[0]} is below the required semver:${required}, set by ${reasonsAt(reasons, required)}.`,
    );
  }
  if (declared.includes('semver:major')) {
    const section = parseSections(body).get(BREAKING_HEADING);
    if (!section || !hasContent(section)) {
      problems.push(
        `semver:major needs a non-empty "## Breaking change" section: what breaks for a consumer and the migration path.`,
      );
    }
  }
  return { required, declared, problems };
}

export function formatResult({ required, declared, problems }) {
  if (problems.length === 0) {
    return `semver-check: ${declared[0]} matches the required semver:${required}.\n`;
  }
  return [
    `semver-check: ${problems.length} problem(s). Rules: ${SOURCE_DOC}`,
    ...problems.map((problem) => `- ${problem}`),
    '',
  ].join('\n');
}

function readLabels(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error('--labels must hold a JSON array');
  }
  return parsed.map((label) => (typeof label === 'string' ? label : label?.name)).filter(Boolean);
}

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (flag === '--resolve') {
      options.resolve = true;
      index -= 1;
      continue;
    }
    if (!['--classify', '--body', '--labels'].includes(flag) || argv[index + 1] === undefined) {
      throw new Error(
        'usage: semver-check.mjs --classify <json file> --body <file> [--labels <json file>] [--resolve]',
      );
    }
    options[flag.slice(2)] = argv[index + 1];
  }
  if (!options.classify || !options.body) {
    throw new Error('--classify and --body are required');
  }
  return options;
}

function main(argv) {
  let checked;
  try {
    const options = parseOptions(argv);
    const result = JSON.parse(readFileSync(options.classify, 'utf8'));
    const body = readFileSync(options.body, 'utf8');
    const labels = options.labels ? readLabels(options.labels) : [];
    if (options.resolve) {
      process.stdout.write(`${JSON.stringify(resolveSemverLabels(result, labels))}\n`);
      return 0;
    }
    checked = checkSemver(result, { labels, body });
  } catch (error) {
    process.stderr.write(`semver-check: ${error.message}\n`);
    return 2;
  }
  process.stdout.write(formatResult(checked));
  return checked.problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
