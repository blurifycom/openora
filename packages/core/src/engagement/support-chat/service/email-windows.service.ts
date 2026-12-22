import {
  type SupportHistoryEmailWindow,
  TimestampSchema,
  type AuditEmailChange,
} from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';

const MAX_PREVIOUS_EMAILS = 3;

const MAX_CLOCK_SKEW_MS = 5_000;

type EmailChange = {
  before: string | null;
  after: string | null;
  at: Date;
  writtenAt: Date;
  timedByChange: boolean;
};

export function withoutRedeliveries(changes: readonly EmailChange[]) {
  const seen = new Set<string>();
  return changes.filter((change) => {
    if (!change.timedByChange) {
      return true;
    }
    const key = JSON.stringify([change.before, change.after, change.at.getTime()]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function buildEmailWindows({
  currentEmail,
  registeredEmail,
  registeredAt,
  changes,
}: {
  currentEmail: User['email'];
  registeredEmail: User['registeredEmail'];
  registeredAt: Date;
  changes: readonly EmailChange[];
}): { windows: SupportHistoryEmailWindow[]; complete: boolean; broken: boolean } {
  const rows = withoutRedeliveries(changes);
  if (!currentEmail) {
    return { windows: [], complete: rows.length === 0, broken: rows.length > 0 };
  }
  const floors: number[] = [];
  let latest = registeredAt.getTime();
  for (const { at } of rows) {
    floors.push(latest);
    latest = Math.max(latest, at.getTime());
  }
  const found: SupportHistoryEmailWindow[] = [];
  let email = currentEmail;
  let to: string | null = null;
  let broken = false;
  for (let k = rows.length - 1; k >= 0; k--) {
    const { before, after, at, writtenAt } = rows[k];
    const wrongTime =
      at.getTime() <= floors[k] || at.getTime() > writtenAt.getTime() + MAX_CLOCK_SKEW_MS;
    if (after !== email || wrongTime) {
      broken = true;
      break;
    }
    found.push({ email, from: at.toISOString(), to });
    if (!before) {
      broken = true;
      break;
    }
    email = before;
    to = at.toISOString();
  }
  if (!broken && registeredEmail && registeredEmail.toLowerCase() !== email.toLowerCase()) {
    broken = true;
  }
  if (!broken) {
    found.push({ email, from: registeredAt.toISOString(), to });
  }
  return {
    windows: found.slice(0, MAX_PREVIOUS_EMAILS + 1).reverse(),
    complete: !broken && found.length <= MAX_PREVIOUS_EMAILS + 1,
    broken,
  };
}

export function boundFirstWindow(
  built: ReturnType<typeof buildEmailWindows>,
  registeredAt: Date,
  others: readonly Pick<EmailChange, 'before' | 'after' | 'at'>[],
): ReturnType<typeof buildEmailWindows> {
  const [first, ...rest] = built.windows;
  if (!built.complete || !first) {
    return built;
  }
  const email = first.email.toLowerCase();
  const until = first.to === null ? Infinity : Date.parse(first.to);
  let latest: { at: Date; took: boolean } | null = null;
  for (const { before, after, at } of others) {
    const took = after?.toLowerCase() === email;
    const inside = at.getTime() > registeredAt.getTime() && at.getTime() < until;
    if (
      inside &&
      (took || before?.toLowerCase() === email) &&
      (!latest || at > latest.at || (at.getTime() === latest.at.getTime() && took))
    ) {
      latest = { at, took };
    }
  }
  if (!latest) {
    return built;
  }
  return {
    windows: latest.took ? rest : [{ ...first, from: latest.at.toISOString() }, ...rest],
    complete: false,
    broken: true,
  };
}

const changedAtOf = (after: Record<string, unknown> | null) => {
  const parsed = TimestampSchema.safeParse(after?.['changedAt']);
  return parsed.success ? new Date(parsed.data) : null;
};

const emailOf = (side: Record<string, unknown> | null) =>
  typeof side?.['email'] === 'string' && side['email'] ? side['email'] : null;

export const toEmailChange = ({ before, after, at }: AuditEmailChange): EmailChange => {
  const changedAt = changedAtOf(after);
  return {
    before: emailOf(before),
    after: emailOf(after),
    at: changedAt ?? at,
    writtenAt: at,
    timedByChange: changedAt !== null,
  };
};
