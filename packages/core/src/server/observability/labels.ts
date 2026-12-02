const LABEL_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
const IDENTIFIER_LIKE = /[a-z0-9]{20,}|[0-9a-f]{8,}/;
const SEGMENT_PATTERN = /^[a-z]+\d{0,3}$/;
const OVERFLOW_LABEL = 'other';

function isBoundedName(value: string): boolean {
  const segments = value.split(/[_.-]/);
  return (
    LABEL_PATTERN.test(value) &&
    !IDENTIFIER_LIKE.test(value) &&
    segments.every((segment) => SEGMENT_PATTERN.test(segment)) &&
    segments.filter((segment) => /\d/.test(segment)).length <= 1
  );
}

export function boundedLabel(value: string): string {
  const normalized = value.trim().toLowerCase();
  return isBoundedName(normalized) ? normalized : OVERFLOW_LABEL;
}
