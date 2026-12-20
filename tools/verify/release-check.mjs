import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUMP_RANK = { none: -1, patch: 0, minor: 1, major: 2 };
const SEMVER_LABEL = /^semver:(patch|minor|major)$/;

const highest = (bumps) =>
  bumps.reduce((top, bump) => (BUMP_RANK[bump] > BUMP_RANK[top] ? bump : top), 'none');

export function labelBumpOf(labels) {
  return highest(labels.map((label) => SEMVER_LABEL.exec(label)?.[1]).filter(Boolean));
}

export function evaluateRelease({ previousTag, merged, changesetBumps }) {
  if (!previousTag) {
    return { previousTag: null, labelBump: 'none', changesetBump: 'none', problems: [] };
  }
  const unlabelled = merged
    .filter((pr) => labelBumpOf(pr.labels) === 'none')
    .map((pr) => `#${pr.number} has no semver:* label`);
  const labelBump = highest(merged.map((pr) => labelBumpOf(pr.labels)));
  const changesetBump = highest(changesetBumps);
  const problems = [...unlabelled];
  if (BUMP_RANK[changesetBump] < BUMP_RANK[labelBump]) {
    problems.push(
      `pending changesets give ${changesetBump} but the merged PRs since ${previousTag} require ${labelBump}`,
    );
  }
  return { previousTag, labelBump, changesetBump, problems };
}

export function prNumbersFrom(subjects) {
  const numbers = subjects.flatMap((subject) =>
    [...subject.matchAll(/\(#(\d+)\)/g)].map((match) => Number(match[1])),
  );
  return [...new Set(numbers)].sort((a, b) => a - b);
}

export function bumpsFromStatus(status) {
  return (status.releases ?? []).map((release) => release.type);
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1e8 });
}

function previousTag() {
  try {
    return git(['describe', '--tags', '--abbrev=0', '--match', 'v*']).trim();
  } catch {
    return null;
  }
}

function repository() {
  return (
    process.env['GITHUB_REPOSITORY'] ??
    execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], {
      encoding: 'utf8',
    }).trim()
  );
}

function prLabels(repo, number) {
  try {
    const names = execFileSync(
      'gh',
      ['api', `repos/${repo}/pulls/${number}`, '--jq', '[.labels[].name]'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return JSON.parse(names);
  } catch (error) {
    throw new Error(
      `cannot read the labels of #${number} in ${repo}: ${error.stderr?.trim() ?? error.message}`,
    );
  }
}

function changesetBumps() {
  const dir = mkdtempSync(join(tmpdir(), 'release-check-'));
  try {
    const output = join(dir, 'status.json');
    spawnSync('pnpm', ['changeset', 'status', '--output', output], { encoding: 'utf8' });
    return existsSync(output) ? bumpsFromStatus(JSON.parse(readFileSync(output, 'utf8'))) : [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const tag = previousTag();
  if (!tag) {
    process.stdout.write('release-check: no previous v* tag, nothing to reconcile. Passed.\n');
    return 0;
  }
  const repo = repository();
  const numbers = prNumbersFrom(git(['log', `${tag}..HEAD`, '--format=%s']).split('\n'));
  const merged = numbers.map((number) => ({ number, labels: prLabels(repo, number) }));
  const result = evaluateRelease({ previousTag: tag, merged, changesetBumps: changesetBumps() });
  process.stdout.write(
    `release-check: since ${tag}, ${merged.length} merged PR(s) require ${result.labelBump}; pending changesets give ${result.changesetBump}.\n`,
  );
  if (result.problems.length === 0) {
    process.stdout.write('release-check: passed.\n');
    return 0;
  }
  for (const problem of result.problems) {
    process.stdout.write(`- ${problem}\n`);
  }
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`release-check: ${error.message}\n`);
    process.exitCode = 2;
  }
}
