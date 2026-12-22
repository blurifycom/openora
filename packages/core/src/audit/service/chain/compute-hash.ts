import { type Cell, createCell } from '@openora/core/contracts';
import { createHash } from 'node:crypto';
import type { AuditLog } from '../../schema/index.js';
import { isRecord } from '../shared/is-record.js';

export type CanonicalHashInput = Pick<
  AuditLog,
  | 'id'
  | 'actorId'
  | 'actorType'
  | 'action'
  | 'resourceType'
  | 'resourceId'
  | 'before'
  | 'after'
  | 'result'
  | 'seq'
  | 'prevHash'
> & { createdAt: string };

function hasToJson(value: unknown): value is { toJSON: () => unknown } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'toJSON' in value &&
    typeof value.toJSON === 'function'
  );
}

export function sortKeysDeep(value: unknown): unknown {
  const json = hasToJson(value) ? value.toJSON() : value;
  if (Array.isArray(json)) {
    return json.map(sortKeysDeep);
  }
  if (!isRecord(json)) {
    return json;
  }
  return Object.fromEntries(
    Object.keys(json)
      .toSorted()
      .map((key) => [key, sortKeysDeep(json[key])]),
  );
}

function isIsoTimestamp(value: string): boolean {
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
}

const LEGACY_DATE_POSITIONS_MAX = 12;

type TimestampCursor = Cell<number>;

function withTimestampsReplaced(
  value: unknown,
  replace: (index: number) => boolean,
  cursor: TimestampCursor,
): unknown {
  if (typeof value === 'string') {
    if (!isIsoTimestamp(value)) {
      return value;
    }
    const index = cursor.get();
    cursor.set(index + 1);
    return replace(index) ? {} : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => withTimestampsReplaced(item, replace, cursor));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        withTimestampsReplaced(item, replace, cursor),
      ]),
    );
  }
  return value;
}

export function isoTimestampCount(fields: CanonicalHashInput): number {
  const cursor = createCell(0);
  withTimestampsReplaced(fields.before ?? null, () => false, cursor);
  withTimestampsReplaced(fields.after ?? null, () => false, cursor);
  return cursor.get();
}

export function* legacyDateSelections(positions: number): Generator<(index: number) => boolean> {
  yield () => true;
  if (positions > LEGACY_DATE_POSITIONS_MAX) {
    return;
  }
  const partialMasks = Math.max(2 ** positions - 2, 0);
  for (const offset of Array(partialMasks).keys()) {
    const mask = partialMasks - offset;
    yield (index) => (mask & (1 << index)) !== 0;
  }
}

function canonicalHashInput(
  fields: CanonicalHashInput,
  snapshotForm: (value: unknown) => unknown,
): string {
  return JSON.stringify({
    id: fields.id,
    actorId: fields.actorId,
    actorType: fields.actorType,
    action: fields.action,
    resourceType: fields.resourceType,
    resourceId: fields.resourceId,
    before: snapshotForm(fields.before ?? null),
    after: snapshotForm(fields.after ?? null),
    result: fields.result ?? null,
    seq: fields.seq,
    createdAt: fields.createdAt,
    prevHash: fields.prevHash ?? '',
  });
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export function computeHash(fields: CanonicalHashInput): string {
  return sha256(canonicalHashInput(fields, sortKeysDeep));
}

export function computeLegacyDateHash(
  fields: CanonicalHashInput,
  replace: (index: number) => boolean,
): string {
  const cursor = createCell(0);
  const snapshotForm = (value: unknown) =>
    sortKeysDeep(withTimestampsReplaced(value, replace, cursor));
  return sha256(canonicalHashInput(fields, snapshotForm));
}
