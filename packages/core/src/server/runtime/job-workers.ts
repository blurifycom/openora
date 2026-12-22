export type JobWorkerSelection = {
  include: readonly string[] | null;
  exclude: readonly string[];
};

export type SelectedJobWorkers<T> = {
  consumed: T[];
  skipped: T[];
  idleExclusions: string[];
};

function invalid(entry: string, rule: string): Error {
  return new Error(`[create-app] JOB_WORKERS: "${entry}" ${rule}.`);
}

function assertPattern(pattern: string, entry: string): void {
  if (pattern.length === 0) {
    throw invalid(entry, 'names no queue');
  }
  if (pattern.slice(0, -1).includes('*')) {
    throw invalid(entry, 'may use "*" only at its end, as a prefix');
  }
}

type ParsedEntry = { kind: 'include' | 'exclude'; pattern: string } | { kind: 'all' | 'none' };

function parseEntry(entry: string): ParsedEntry {
  if (entry.startsWith('!')) {
    const pattern = entry.slice(1);
    assertPattern(pattern, entry);
    return { kind: 'exclude', pattern };
  }
  if (entry === '*' || entry === 'all') {
    return { kind: 'all' };
  }
  if (entry === 'none') {
    return { kind: 'none' };
  }
  assertPattern(entry, entry);
  return { kind: 'include', pattern: entry };
}

export function parseJobWorkers(raw: string | undefined): JobWorkerSelection | null {
  const entries = (raw ?? '').split(/[,\s]+/).filter(Boolean);
  if (entries.length === 0) {
    return null;
  }

  const parsed = entries.map(parseEntry);
  const patternsOf = (kind: 'include' | 'exclude') =>
    parsed.flatMap((entry) => (entry.kind === kind ? [entry.pattern] : []));
  const include = patternsOf('include');
  const exclude = patternsOf('exclude');
  const all = parsed.some((entry) => entry.kind === 'all');
  const none = parsed.some((entry) => entry.kind === 'none');
  if (none && entries.length > 1) {
    throw invalid(entries.join(','), 'combines "none" with other entries; "none" stands alone');
  }
  if (all && include.length > 0) {
    throw invalid(entries.join(','), 'combines every queue with named ones; exclude with "!"');
  }

  return { include: none ? [] : include.length > 0 ? include : null, exclude };
}

export function matches(pattern: string, queue: string): boolean {
  return pattern.endsWith('*') ? queue.startsWith(pattern.slice(0, -1)) : queue === pattern;
}

export function selectJobWorkers<T extends { queue: string }>(
  registrations: readonly T[],
  selection: JobWorkerSelection | null,
): SelectedJobWorkers<T> {
  if (selection === null) {
    return { consumed: [...registrations], skipped: [], idleExclusions: [] };
  }

  const queues = [...new Set(registrations.map((r) => r.queue))];
  const unmatched = (selection.include ?? []).filter((p) => !queues.some((q) => matches(p, q)));
  if (unmatched.length > 0) {
    throw new Error(
      `[create-app] JOB_WORKERS names queues this process does not register: ` +
        `${unmatched.join(', ')}. Registered queues: ${queues.join(', ') || '(none)'}. ` +
        'Fix the pattern, or run it in the service the module that registers the queue is ' +
        'home to.',
    );
  }

  const consumes = (queue: string): boolean =>
    (selection.include === null || selection.include.some((p) => matches(p, queue))) &&
    !selection.exclude.some((p) => matches(p, queue));
  return {
    consumed: registrations.filter((r) => consumes(r.queue)),
    skipped: registrations.filter((r) => !consumes(r.queue)),
    idleExclusions: selection.exclude.filter((p) => !queues.some((q) => matches(p, q))),
  };
}
