import { execFileSync } from 'node:child_process';

const TAG_PREFIX = 'refs/tags/';
const PEELED_SUFFIX = '^{}';
const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

export function parseLsRemoteTags(output) {
  const direct = new Map();
  const peeled = new Map();
  for (const line of output.split('\n').filter(Boolean)) {
    const [sha, ref] = line.split('\t');
    if (!ref?.startsWith(TAG_PREFIX)) {
      continue;
    }
    if (ref.endsWith(PEELED_SUFFIX)) {
      peeled.set(ref.slice(TAG_PREFIX.length, -PEELED_SUFFIX.length), sha);
    } else {
      direct.set(ref.slice(TAG_PREFIX.length), sha);
    }
  }
  return [...direct].map(([name, sha]) => ({ name, sha: peeled.get(name) ?? sha }));
}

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

export function listRemoteTags() {
  return parseLsRemoteTags(
    execFileSync('git', ['ls-remote', '--tags', 'origin', 'v*'], { encoding: 'utf8' }),
  );
}
