#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const defaultRoot = join(dirname(scriptPath), '../..');
const repoRoot = process.argv[2] ?? defaultRoot;

const selfPath = relative(defaultRoot, scriptPath);

const BINARY_PROBE_BYTES = 8000;

const sha256 = (token: string) => createHash('sha256').update(token).digest('hex');

const CLIENT_TICKET_PREFIX_SHA256 = new Set([
  '04e5ddb5f597ead240950033a697c342cbb84a3c5500c3024102483060cfdf59',
]);

const CLIENT_VENDOR_NAME_SHA256 = new Set([
  '62c7d7d9e6e7d494c6db1b03ce73da96fafdcb992ebc64002d095f3578912f2e',
  '778cbf1e58b2136bba7f56e602180ed68269a8fe0513cbdaccdad2119e93dd8a',
]);

const isTicketPrefix = (letters: string) =>
  CLIENT_TICKET_PREFIX_SHA256.has(sha256(letters.toLowerCase()));

const PATH_TICKET = /(?<![A-Za-z])([A-Za-z]+)-?(\d+)/g;
const CONTENT_TICKET = /(?<![A-Za-z])([A-Za-z]+)-(\d+)\b/g;
const WORD_TOKEN = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;

const VENDOR_EXAMPLE_EXEMPT_FILES = new Set([
  'packages/core/src/contracts/adapters/kyc.ts',
  'packages/core/src/contracts/schemas/platform-config.ts',
]);
const isVendorExampleExempt = (file: string) =>
  VENDOR_EXAMPLE_EXEMPT_FILES.has(file) || file.startsWith('docs/adapters/');

const isText = (buffer: Buffer) => !buffer.subarray(0, BINARY_PROBE_BYTES).includes(0);

const LONG_TOKEN_MIN_LENGTH = 5;

const containsVendorName = (lowered: string) => {
  if (lowered.length < LONG_TOKEN_MIN_LENGTH) {
    return CLIENT_VENDOR_NAME_SHA256.has(sha256(lowered));
  }
  for (let start = 0; start + LONG_TOKEN_MIN_LENGTH <= lowered.length; start++) {
    for (let end = start + LONG_TOKEN_MIN_LENGTH; end <= lowered.length; end++) {
      if (CLIENT_VENDOR_NAME_SHA256.has(sha256(lowered.slice(start, end)))) {
        return true;
      }
    }
  }
  return false;
};

const vendorVerdicts = new Map<string, boolean>();
const isVendorName = (token: string) => {
  const lowered = token.toLowerCase();
  const cached = vendorVerdicts.get(lowered);
  if (cached !== undefined) {
    return cached;
  }
  const verdict = containsVendorName(lowered);
  vendorVerdicts.set(lowered, verdict);
  return verdict;
};

const trackedFiles = execFileSync('git', ['ls-files', '-z'], {
  cwd: repoRoot,
  maxBuffer: 64 * 1024 * 1024,
})
  .toString('utf8')
  .split('\0')
  .filter(Boolean)
  .filter((file) => file !== selfPath);

const explainTicket = (token: string, where: string) =>
  `client ticket id "${token}" ${where}. Name the file, or describe the behaviour, ` +
  'for what it verifies; ticket ids belong in the commit message and the PR description, not in a public repo.';

const explainVendorName = (token: string, where: string) =>
  `client/vendor name "${token}" ${where}. Use a generic operator/vendor reference instead; ` +
  'a name that identifies who this was built for or against does not belong in a public repo.';

const ticketHitsIn = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].filter((match) => isTicketPrefix(match[1])).map((match) => match[0]);

const pathFailures = trackedFiles.flatMap((file) =>
  ticketHitsIn(file, PATH_TICKET).map(
    (token) => `  ${file}: ${explainTicket(token.toLowerCase(), 'in filename')}`,
  ),
);

const contentFailures = trackedFiles.flatMap((file) => {
  let buffer: Buffer;
  try {
    buffer = readFileSync(join(repoRoot, file));
  } catch {
    return [];
  }
  if (!isText(buffer)) {
    return [];
  }

  const vendorExempt = isVendorExampleExempt(file);
  return buffer
    .toString('utf8')
    .split('\n')
    .flatMap((line, i) => {
      const ticketHits = ticketHitsIn(line, CONTENT_TICKET).map(
        (token) => `  ${file}:${i + 1}: ${explainTicket(token, `on line ${i + 1}`)}`,
      );
      const vendorHits = vendorExempt
        ? []
        : (line.match(WORD_TOKEN) ?? [])
            .filter(isVendorName)
            .map((token) => `  ${file}:${i + 1}: ${explainVendorName(token, `on line ${i + 1}`)}`);
      return [...ticketHits, ...vendorHits];
    });
});

const failures = [...pathFailures, ...contentFailures];

if (failures.length > 0) {
  console.error(
    `[FAIL] oss-hygiene: ${failures.length} client ticket/name reference(s):\n${failures.join('\n')}`,
  );
  process.exit(1);
}

console.log(
  `[PASS] oss-hygiene: no client ticket or client/vendor name references across ${trackedFiles.length} tracked files.`,
);
