const LABEL_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
const IDENTIFIER_LIKE = /^\d|[a-z0-9]{20,}|[0-9a-f]{8,}|\d{2,}|\d[.,e]\d|[a-z]*\d[a-z]*\d/;
const OVERFLOW_LABEL = 'other';

export function boundedLabel(value: string): string {
  const normalized = value.trim().toLowerCase();
  return LABEL_PATTERN.test(normalized) && !IDENTIFIER_LIKE.test(normalized)
    ? normalized
    : OVERFLOW_LABEL;
}
