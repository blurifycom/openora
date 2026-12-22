import { parseArgs } from 'node:util';
import { databaseOf, withDatabase } from '../../migrate.js';
import type { LegacyDateRule } from '../chain/hash-version-at.js';
import { CopyError } from './copy.errors.js';

export const USAGE =
  'usage: openora-audit-copy [--apply] [--fence | --drain-outbox | --retire | --seal-hash-epochs] [--legacy-dates-before-seq <seq>]';

export function targetUrlOf(adminUrl: string, auditUrl: string): string {
  const database = databaseOf(auditUrl);
  if (database === databaseOf(adminUrl)) {
    throw new CopyError('AUDIT_DATABASE_URL must name a database other than the main one');
  }
  return withDatabase(adminUrl, database);
}

export function required(env: Record<string, string | undefined>, key: string): string {
  const value = env[key];
  if (!value) {
    throw new CopyError(`${key} is required`);
  }
  return value;
}

type Flags = {
  apply: boolean;
  fence: boolean;
  drain: boolean;
  retire: boolean;
  seal: boolean;
  legacyDates: LegacyDateRule;
};

function legacyDatesOf(value: string | undefined): LegacyDateRule {
  if (value === undefined) {
    return {};
  }
  const beforeSeq = /^[1-9][0-9]*$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(beforeSeq)) {
    throw new CopyError(`--legacy-dates-before-seq is not a positive whole number\n${USAGE}`);
  }
  return { beforeSeq };
}

function parsedArgs(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        apply: { type: 'boolean' },
        fence: { type: 'boolean' },
        'drain-outbox': { type: 'boolean' },
        retire: { type: 'boolean' },
        'seal-hash-epochs': { type: 'boolean' },
        'legacy-dates-before-seq': { type: 'string' },
      },
      strict: true,
    }).values;
  } catch {
    throw new CopyError(USAGE);
  }
}

export function parseFlags(argv: readonly string[]): Flags {
  const values = parsedArgs(argv);
  return {
    apply: values.apply === true,
    fence: values.fence === true,
    drain: values['drain-outbox'] === true,
    retire: values.retire === true,
    seal: values['seal-hash-epochs'] === true,
    legacyDates: legacyDatesOf(values['legacy-dates-before-seq']),
  };
}
