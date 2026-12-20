import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MIGRATION_RULES = {
  'index-not-concurrent': 'Index built without CONCURRENTLY on an existing table blocks writes.',
  'concurrently-in-transaction':
    'CONCURRENTLY cannot run inside the transaction openora-migrate opens for every file.',
  'unique-on-existing':
    'Unique index or constraint on an existing table locks it and fails on duplicates.',
  'not-null-no-default': 'NOT NULL column added without a default fails on a table with rows.',
  'volatile-default': 'Column added with a volatile default or generated value rewrites the table.',
  'set-not-null': 'SET NOT NULL scans the whole table under an exclusive lock.',
  'constraint-not-valid':
    'Foreign key or CHECK added without NOT VALID scans the table under lock.',
  'type-change': 'Column type change rewrites the table and breaks the previous release.',
  rename: 'Rename breaks code from the previous release that still uses the old name.',
  drop: 'Drop loses data and breaks code from the previous release.',
  'drop-guard':
    'Drop of an index, trigger, function or policy removes a guarantee or a query path the previous release relies on.',
  'disable-trigger': 'Disabling a trigger skips the checks or audit writes it enforces.',
  'lock-table': 'Explicit table lock blocks reads or writes for the rest of the migration.',
  'enum-value-used': 'Enum value added and used in the same transaction fails in Postgres.',
  backfill: 'Data backfill in a migration holds locks for its whole run; batch it instead.',
  unparseable: 'Statement the analyzer cannot read; review it by hand.',
};

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
const NAME = String.raw`(${IDENT}(?:\.${IDENT})*)`;
const VOLATILE =
  /\b(?:random|gen_random_uuid|uuid_generate_v\d\w*|clock_timestamp|timeofday|nextval|txid_current)\s*\(/i;
const SAFE_STATEMENT = new RegExp(
  [
    String.raw`^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE|TRIGGER|CONSTRAINT TRIGGER|EXTENSION|SCHEMA|SEQUENCE|VIEW|MATERIALIZED VIEW|POLICY|ROLE|DOMAIN|AGGREGATE|RULE|PUBLICATION|TYPE)\b`,
    String.raw`^(?:COMMENT ON|GRANT|REVOKE|SET|RESET|SELECT|ANALYZE|REFRESH MATERIALIZED VIEW)\b`,
    String.raw`^ALTER (?:SEQUENCE|FUNCTION|PROCEDURE|SCHEMA|POLICY|ROLE|DEFAULT PRIVILEGES|VIEW|MATERIALIZED VIEW|EXTENSION|DOMAIN|INDEX|TRIGGER|PUBLICATION)\b`,
    String.raw`^DROP (?:EXTENSION|PROCEDURE|RULE|PUBLICATION)\b`,
  ].join('|'),
  'i',
);

function normalizeName(raw) {
  const parts = raw.match(new RegExp(IDENT, 'g')) ?? [raw];
  const last = parts[parts.length - 1];
  return last.startsWith('"') ? last.slice(1, -1).replaceAll('""', '"') : last.toLowerCase();
}

function splitStatements(sql, firstLine = 1) {
  const statements = [];
  let line = firstLine;
  let start = -1;
  let startLine = firstLine;
  let text = '';
  let index = 0;
  const flush = () => {
    const trimmed = text.trim();
    if (trimmed) {
      statements.push({ line: startLine, text: trimmed });
    }
    text = '';
    start = -1;
  };
  const begin = () => {
    if (start === -1) {
      start = index;
      startLine = line;
    }
  };
  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];
    if (char === '\n') {
      line += 1;
      text += char;
      index += 1;
      continue;
    }
    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', index);
      index = end === -1 ? sql.length : end;
      text += ' ';
      continue;
    }
    if (char === '/' && next === '*') {
      let depth = 1;
      let cursor = index + 2;
      while (cursor < sql.length && depth > 0) {
        if (sql[cursor] === '/' && sql[cursor + 1] === '*') {
          depth += 1;
          cursor += 2;
        } else if (sql[cursor] === '*' && sql[cursor + 1] === '/') {
          depth -= 1;
          cursor += 2;
        } else {
          if (sql[cursor] === '\n') {
            line += 1;
          }
          cursor += 1;
        }
      }
      if (depth > 0) {
        return { statements, error: { line, message: 'unterminated block comment' } };
      }
      index = cursor;
      text += ' ';
      continue;
    }
    if (/\s/.test(char)) {
      text += char;
      index += 1;
      continue;
    }
    begin();
    if (char === ';') {
      flush();
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      let cursor = index + 1;
      while (cursor < sql.length) {
        if (sql[cursor] === char) {
          if (sql[cursor + 1] === char) {
            cursor += 2;
            continue;
          }
          break;
        }
        if (sql[cursor] === '\n') {
          line += 1;
        }
        cursor += 1;
      }
      if (cursor >= sql.length) {
        return { statements, error: { line: startLine, message: 'unterminated quoted text' } };
      }
      text += sql.slice(index, cursor + 1);
      index = cursor + 1;
      continue;
    }
    if (char === '$') {
      const tag = /^\$[A-Za-z_]?\w*\$/.exec(sql.slice(index));
      if (tag) {
        const close = sql.indexOf(tag[0], index + tag[0].length);
        if (close === -1) {
          return { statements, error: { line: startLine, message: 'unterminated dollar quote' } };
        }
        const body = sql.slice(index, close + tag[0].length);
        line += body.split('\n').length - 1;
        text += body;
        index = close + tag[0].length;
        continue;
      }
    }
    text += char;
    index += 1;
  }
  flush();
  return { statements, error: null };
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (const char of text) {
    if (quote) {
      current += char;
      if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const match = (pattern, text) => new RegExp(pattern, 'i').exec(text);

function alterTableAction(action) {
  const columnAdd = match(
    String.raw`^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(?!CONSTRAINT\b|PRIMARY KEY\b|UNIQUE\b|FOREIGN KEY\b|CHECK\b|EXCLUDE\b)${NAME} (.*)$`,
    action,
  );
  if (columnAdd) {
    const definition = columnAdd[2];
    const rules = [];
    const hasDefault = /\bDEFAULT\b/i.test(definition);
    if (/\bNOT NULL\b/i.test(definition) && !hasDefault && !/\bGENERATED\b/i.test(definition)) {
      rules.push('not-null-no-default');
    }
    if (
      (hasDefault && VOLATILE.test(definition)) ||
      /^(?:small|big)?serial\b/i.test(definition) ||
      /\bGENERATED\b/i.test(definition)
    ) {
      rules.push('volatile-default');
    }
    if (/\bREFERENCES\b|\bCHECK\s*\(/i.test(definition)) {
      rules.push('constraint-not-valid');
    }
    if (/\bUNIQUE\b|\bPRIMARY KEY\b/i.test(definition)) {
      rules.push('unique-on-existing');
    }
    return rules;
  }
  const constraintAdd = match(
    String.raw`^ADD (?:CONSTRAINT ${NAME} )?(FOREIGN KEY|CHECK|UNIQUE|PRIMARY KEY|EXCLUDE)\b(.*)$`,
    action,
  );
  if (constraintAdd) {
    const kind = constraintAdd[2].toUpperCase();
    const rest = constraintAdd[3];
    if (kind === 'FOREIGN KEY' || kind === 'CHECK') {
      return /\bNOT VALID\b/i.test(rest) ? [] : ['constraint-not-valid'];
    }
    return /\bUSING INDEX\b/i.test(rest) ? [] : ['unique-on-existing'];
  }
  if (match(String.raw`^ALTER (?:COLUMN )?${NAME} (?:SET DATA )?TYPE\b`, action)) {
    return ['type-change'];
  }
  if (match(String.raw`^ALTER (?:COLUMN )?${NAME} SET NOT NULL$`, action)) {
    return ['set-not-null'];
  }
  if (
    match(
      String.raw`^ALTER (?:COLUMN )?${NAME} (?:SET DEFAULT|DROP DEFAULT|DROP NOT NULL|SET STATISTICS|SET STORAGE|SET \(|RESET \(|ADD GENERATED|SET GENERATED|DROP IDENTITY|DROP EXPRESSION|SET COMPRESSION)\b`,
      action,
    )
  ) {
    return [];
  }
  if (
    match(
      String.raw`^RENAME (?:COLUMN )?(?!CONSTRAINT\b)${NAME} TO\b|^RENAME TO\b|^SET SCHEMA\b`,
      action,
    )
  ) {
    return ['rename'];
  }
  if (match(String.raw`^DROP (?:COLUMN |CONSTRAINT )?(?:IF EXISTS )?${NAME}`, action)) {
    return ['drop'];
  }
  if (match(String.raw`^DISABLE TRIGGER\b`, action)) {
    return ['disable-trigger'];
  }
  if (
    match(
      String.raw`^(?:RENAME CONSTRAINT|VALIDATE CONSTRAINT|ENABLE|DISABLE|FORCE|NO FORCE|OWNER TO|SET \(|RESET \(|REPLICA IDENTITY|CLUSTER|SET WITHOUT|ATTACH PARTITION|DETACH PARTITION|INHERIT|NO INHERIT|ALTER CONSTRAINT)\b`,
      action,
    )
  ) {
    return [];
  }
  return ['unparseable'];
}

function analyzeStatement(text, context) {
  const created = (name) => context.tables.has(normalizeName(name));
  const createTable = match(
    String.raw`^CREATE (?:UNLOGGED |TEMP |TEMPORARY )?TABLE (?:IF NOT EXISTS )?${NAME}`,
    text,
  );
  if (createTable) {
    context.tables.add(normalizeName(createTable[1]));
    return [];
  }
  const createIndex = match(
    String.raw`^CREATE (UNIQUE )?INDEX (CONCURRENTLY )?(?:IF NOT EXISTS )?(?:${NAME} )?ON (?:ONLY )?${NAME}`,
    text,
  );
  if (createIndex) {
    if (createIndex[3]) {
      context.indexes.add(normalizeName(createIndex[3]));
    }
    const rules = createIndex[2] ? ['concurrently-in-transaction'] : [];
    if (created(createIndex[4])) {
      return rules;
    }
    if (!createIndex[2]) {
      rules.push('index-not-concurrent');
    }
    if (createIndex[1]) {
      rules.push('unique-on-existing');
    }
    return rules;
  }
  const createEnum = match(String.raw`^CREATE TYPE ${NAME} AS ENUM\b`, text);
  if (createEnum) {
    context.types.add(normalizeName(createEnum[1]));
    return [];
  }
  const addValue = match(
    String.raw`^ALTER TYPE ${NAME} ADD VALUE (?:IF NOT EXISTS )?('(?:[^']|'')*')`,
    text,
  );
  if (addValue) {
    if (!context.types.has(normalizeName(addValue[1]))) {
      context.addedValues.push(addValue[2]);
    }
    return [];
  }
  const alterType = match(String.raw`^ALTER TYPE ${NAME} (.*)$`, text);
  if (alterType) {
    if (context.types.has(normalizeName(alterType[1]))) {
      return [];
    }
    return /^RENAME\b/i.test(alterType[2]) ? ['rename'] : [];
  }
  const alterTable = match(String.raw`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?${NAME} (.*)$`, text);
  if (alterTable) {
    if (created(alterTable[1])) {
      return [];
    }
    return splitTopLevel(alterTable[2]).flatMap(alterTableAction);
  }
  const drop = match(
    String.raw`^(?:DROP (?:TABLE|TYPE|SCHEMA|VIEW|MATERIALIZED VIEW|SEQUENCE) (?:IF EXISTS )?|TRUNCATE (?:TABLE )?(?:ONLY )?)${NAME}`,
    text,
  );
  if (drop) {
    const name = normalizeName(drop[1]);
    return context.tables.has(name) || context.types.has(name) ? [] : ['drop'];
  }
  const dropIndex = match(
    String.raw`^DROP INDEX (?:CONCURRENTLY )?(?:IF EXISTS )?${NAME}(?: (?:CASCADE|RESTRICT))?$`,
    text,
  );
  if (dropIndex) {
    return context.indexes.has(normalizeName(dropIndex[1])) ? [] : ['drop-guard'];
  }
  if (/^DROP (?:INDEX|TRIGGER|FUNCTION|POLICY)\b/i.test(text)) {
    return ['drop-guard'];
  }
  if (/^LOCK\b/i.test(text)) {
    return ['lock-table'];
  }
  const write = match(
    String.raw`^(?:UPDATE (?:ONLY )?|DELETE FROM (?:ONLY )?|INSERT INTO )${NAME}(.*)$`,
    text,
  );
  if (write) {
    if (created(write[1])) {
      return [];
    }
    if (/^INSERT/i.test(text) && !/\bSELECT\b/i.test(write[2])) {
      return [];
    }
    return ['backfill'];
  }
  if (/^WITH\b/i.test(text)) {
    return /\b(?:UPDATE|INSERT|DELETE)\b/i.test(text) ? ['backfill'] : [];
  }
  if (/^DO\b/i.test(text)) {
    return analyzeDoBlock(text, context);
  }
  if (SAFE_STATEMENT.test(text)) {
    return [];
  }
  return ['unparseable'];
}

function analyzeDoBlock(text, context) {
  const body = /^DO\s+(\$[A-Za-z_]?\w*\$)([\s\S]*)\1\s*(?:LANGUAGE\s+plpgsql\s*)?$/i.exec(text);
  if (!body) {
    return ['unparseable'];
  }
  const block = /^\s*BEGIN\b([\s\S]*?)(?:\bEXCEPTION\b[\s\S]*)?\bEND\s*;?\s*$/i.exec(body[2]);
  if (!block) {
    return ['unparseable'];
  }
  const inner = splitStatements(block[1]);
  if (inner.error) {
    return ['unparseable'];
  }
  if (
    inner.statements.some(({ text: statement }) =>
      /^(?:IF|FOR|LOOP|WHILE|PERFORM|RAISE|EXECUTE|RETURN|CASE|DECLARE|BEGIN|<<)\b|:=/i.test(
        flat(statement),
      ),
    )
  ) {
    return ['unparseable'];
  }
  return inner.statements.flatMap(({ text: statement }) =>
    analyzeStatement(flat(statement), context),
  );
}

export function lintMigration(sql) {
  const context = { tables: new Set(), types: new Set(), indexes: new Set(), addedValues: [] };
  const { statements, error } = splitStatements(sql);
  const flags = [];
  for (const { line, text } of statements) {
    const statement = flat(text);
    const usesAddedValue = context.addedValues.some((value) => statement.includes(value));
    const rules = analyzeStatement(statement, context);
    if (usesAddedValue) {
      rules.push('enum-value-used');
    }
    for (const rule of new Set(rules)) {
      flags.push({ rule, line, statement: statement.slice(0, 200) });
    }
  }
  if (error) {
    flags.push({ rule: 'unparseable', line: error.line, statement: error.message });
  }
  return flags;
}

function main(argv) {
  const summary = argv.includes('--summary');
  const files = argv.filter((arg) => !arg.startsWith('--'));
  if (files.length === 0) {
    process.stderr.write('usage: migration-lint.mjs [--summary] <file.sql>...\n');
    process.exit(2);
  }
  const results = files.map((file) => ({ file, flags: lintMigration(readFileSync(file, 'utf8')) }));
  if (summary) {
    const counts = {};
    for (const { flags } of results) {
      for (const { rule } of flags) {
        counts[rule] = (counts[rule] ?? 0) + 1;
      }
    }
    const flagged = results.filter(({ flags }) => flags.length > 0).length;
    process.stdout.write(
      `${JSON.stringify({ files: results.length, flagged, counts }, null, 2)}\n`,
    );
    return;
  }
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
