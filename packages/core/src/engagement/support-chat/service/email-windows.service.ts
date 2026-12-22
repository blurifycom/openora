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
  const floorBefore = new Map<number, number>();
  rows.reduce((latest, { at }, index) => {
    floorBefore.set(index, latest);
    return Math.max(latest, at.getTime());
  }, registeredAt.getTime());
  const newestFirst = rows.toReversed();
  const steps = newestFirst.map((row, position) => {
    const newer = newestFirst[position - 1];
    const email = newer ? newer.before : currentEmail;
    const floor = floorBefore.get(rows.length - 1 - position) ?? registeredAt.getTime();
    const wrongTime =
      row.at.getTime() <= floor || row.at.getTime() > row.writtenAt.getTime() + MAX_CLOCK_SKEW_MS;
    return {
      ...row,
      email,
      to: newer ? newer.at.toISOString() : null,
      isLinked: row.after === email && !wrongTime,
    };
  });
  const failedAt = steps.findIndex((step) => !step.isLinked || !step.before);
  const linked =
    failedAt === -1 ? steps : steps.slice(0, steps[failedAt].isLinked ? failedAt + 1 : failedAt);
  const oldest = newestFirst.at(-1);
  const firstEmail = oldest?.before ?? currentEmail;
  const broken =
    failedAt !== -1 ||
    Boolean(registeredEmail && registeredEmail.toLowerCase() !== firstEmail.toLowerCase());
  const found: SupportHistoryEmailWindow[] = [
    ...linked.flatMap(({ email, at, to }) =>
      email ? [{ email, from: at.toISOString(), to }] : [],
    ),
    ...(broken
      ? []
      : [
          {
            email: firstEmail,
            from: registeredAt.toISOString(),
            to: oldest?.at.toISOString() ?? null,
          },
        ]),
  ];
  return {
    windows: found.slice(0, MAX_PREVIOUS_EMAILS + 1).toReversed(),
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
  const [latest] = others
    .flatMap(({ before, after, at }) => {
      const took = after?.toLowerCase() === email;
      const inside = at.getTime() > registeredAt.getTime() && at.getTime() < until;
      return inside && (took || before?.toLowerCase() === email) ? [{ at, took }] : [];
    })
    .toSorted((a, b) => b.at.getTime() - a.at.getTime() || Number(b.took) - Number(a.took));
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
