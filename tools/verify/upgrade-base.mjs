import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

export function latestReleaseTag(tags) {
  return tags
    .map((tag) => ({ tag, match: RELEASE_TAG.exec(tag) }))
    .filter(({ match }) => match !== null)
    .map(({ tag, match }) => ({ tag, version: match.slice(1).map(Number) }))
    .sort(
      (a, b) =>
        b.version[0] - a.version[0] || b.version[1] - a.version[1] || b.version[2] - a.version[2],
    )[0]?.tag;
}

export function selectUpgradeBase({ event, baseSha, tags = [] }) {
  if (event === 'pull_request') {
    if (!baseSha) {
      throw new Error('a pull_request upgrade needs the PR base sha');
    }
    return baseSha;
  }
  if (event === 'push') {
    return latestReleaseTag(tags) ?? 'HEAD~1';
  }
  throw new Error(`no upgrade base for event "${event}"`);
}

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!['--event', '--base-sha'].includes(flag) || argv[index + 1] === undefined) {
      throw new Error('usage: upgrade-base.mjs --event <name> [--base-sha <sha>]');
    }
    options[flag.slice(2)] = argv[index + 1];
  }
  return options;
}

function main(argv) {
  try {
    const options = parseOptions(argv);
    const tags = execFileSync('git', ['tag', '--list', 'v*'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    process.stdout.write(
      `${selectUpgradeBase({ event: options.event, baseSha: options['base-sha'], tags })}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`upgrade-base: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
