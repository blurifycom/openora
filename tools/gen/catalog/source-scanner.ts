const REGEX_PRECEDERS = '(,=:[!&|?{};>';

const REGEX_PRECEDING_WORDS: ReadonlySet<string> = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'instanceof',
  'yield',
  'await',
]);

const IDENTIFIER_CHAR = /[\w$]/;

const CLOSERS: Record<string, string> = { '{': '}', '[': ']', '(': ')' };

function startsRegex(prev: string, prevWord: string): boolean {
  return prev === '' || REGEX_PRECEDERS.includes(prev) || REGEX_PRECEDING_WORDS.has(prevWord);
}

function nextWord(src: string, i: number, prevWord: string): string {
  const ch = src[i] ?? '';
  if (IDENTIFIER_CHAR.test(ch)) {
    return IDENTIFIER_CHAR.test(src[i - 1] ?? '') ? prevWord + ch : ch;
  }
  return /\s/.test(ch) ? prevWord : '';
}

function skipString(src: string, start: number): number {
  const quote = src[start];
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      i++;
    } else if (quote === '`' && ch === '$' && src[i + 1] === '{') {
      i = closingBracket(src, i + 1);
      if (i < 0) {
        return -1;
      }
    } else if (ch === quote) {
      return i;
    }
  }
  return -1;
}

function skipRegex(src: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      i++;
    } else if (ch === '[') {
      inClass = true;
    } else if (ch === ']') {
      inClass = false;
    } else if (ch === '/' && !inClass) {
      while (/[a-z]/.test(src[i + 1] ?? '')) {
        i++;
      }
      return i;
    } else if (ch === '\n') {
      return -1;
    }
  }
  return -1;
}

function scanTopLevel(
  src: string,
  from: number,
  visit: (ch: string, index: number) => 'stop' | void,
): boolean {
  let prev = '';
  let prevWord = '';
  for (let i = from; i < src.length; i++) {
    const ch = src[i] ?? '';
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      const newline = src.indexOf('\n', i);
      i = newline === -1 ? src.length : newline;
      continue;
    }
    if (ch === '/' && next === '*') {
      const close = src.indexOf('*/', i + 2);
      if (close === -1) {
        return false;
      }
      i = close + 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(src, i);
      if (i < 0) {
        return false;
      }
      prev = 'x';
      prevWord = '';
      continue;
    }
    if (ch === '/' && startsRegex(prev, prevWord)) {
      i = skipRegex(src, i);
      if (i < 0) {
        return false;
      }
      prev = 'x';
      prevWord = '';
      continue;
    }
    if (visit(ch, i) === 'stop') {
      return true;
    }
    if (ch in CLOSERS) {
      i = closingBracket(src, i);
      if (i < 0) {
        return false;
      }
      prev = ')';
      prevWord = '';
      continue;
    }
    prevWord = nextWord(src, i, prevWord);
    if (!/\s/.test(ch)) {
      prev = ch;
    }
  }
  return true;
}

function withoutComments(src: string): string {
  const out = src.split('');
  let prev = '';
  let prevWord = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i] ?? '';
    const next = src[i + 1];
    if (ch === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? src.indexOf('\n', i) : src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : next === '/' ? end : end + 2;
      for (let j = i; j < stop; j++) {
        if (out[j] !== '\n') {
          out[j] = ' ';
        }
      }
      i = stop - 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipString(src, i);
      if (end < 0) {
        break;
      }
      i = end;
      prev = 'x';
      prevWord = '';
      continue;
    }
    if (ch === '/' && startsRegex(prev, prevWord)) {
      const end = skipRegex(src, i);
      if (end >= 0) {
        i = end;
        prev = 'x';
        prevWord = '';
        continue;
      }
    }
    prevWord = nextWord(src, i, prevWord);
    if (!/\s/.test(ch)) {
      prev = ch;
    }
  }
  return out.join('');
}

function closingBracket(src: string, open: number): number {
  const expected = CLOSERS[src[open] ?? ''];
  let found = -1;
  const balanced = scanTopLevel(src, open + 1, (ch, i) => {
    if (ch === '}' || ch === ']' || ch === ')') {
      found = ch === expected ? i : -1;
      return 'stop';
    }
  });
  return balanced ? found : -1;
}

export function callObjectArguments(src: string, fnName: string, file: string): string[] {
  const code = withoutComments(src);
  const out: string[] = [];
  const call = new RegExp(`\\b${fnName}\\s*(?:<[^()]*?>)?\\s*\\(\\s*\\{`, 'g');
  for (const m of code.matchAll(call)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = closingBracket(code, open);
    if (close > open) {
      out.push(src.slice(open + 1, close));
    } else {
      console.warn(`[catalog] ${file}: ${fnName}({...}) could not be parsed - skipped`);
    }
  }
  return out;
}

export const LEADING_COMMENTS = /^(?:\s*(?:\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/))*\s*/;

export function topLevelSegments(body: string): string[] {
  const segments: string[] = [];
  let start = 0;
  scanTopLevel(body, 0, (ch, i) => {
    if (ch === ',') {
      segments.push(body.slice(start, i));
      start = i + 1;
    }
  });
  segments.push(body.slice(start));
  return segments;
}

export function objectEntries(body: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const raw of topLevelSegments(body)) {
    const segment = raw.replace(LEADING_COMMENTS, '').trim();
    const m = segment.match(/^(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:\s*([\s\S]*)$/);
    if (m) {
      entries.set(m[1] ?? m[2] ?? m[3] ?? '', (m[4] ?? '').trim());
    }
  }
  return entries;
}
