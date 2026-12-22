import * as z from 'zod';
import { errorMessage } from '../kernel/error-message.js';
import type { McpToolContract } from '@openora/core/contracts';

const INPUT_SHAPE_FIX =
  'models send numbers as strings when a tool input is a oneOf; keep a top-level z.object and put conditional rules in .superRefine()';

const FIXED_WIDTH_STRING_FORMATS: ReadonlySet<string> = new Set([
  'uuid',
  'date',
  'time',
  'date-time',
]);

export type Rejection = { problem: string; fix: string };

type InputLabel = 'inputSchema' | 'payloadSchema';

type SchemaLabel = InputLabel | 'outputSchema';

function describeSchema(schema: unknown): string {
  return schema instanceof z.core.$ZodType ? schema._zod.def.type : typeof schema;
}

function fieldLabel(label: string, path: string): string {
  return path ? `${label} field "${path}"` : label;
}

function childPath(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

type JsonSchema = z.core.JSONSchema.JSONSchema;

function convertToJsonSchema(
  convert: () => JsonSchema,
): { jsonSchema: JsonSchema } | { error: string } {
  try {
    return { jsonSchema: convert() };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export function inputSchemaRejection(schema: unknown, label: InputLabel): Rejection | null {
  if (!(schema instanceof z.core.$ZodObject)) {
    return {
      problem: `${label} must be a top-level z.object, not ${describeSchema(schema)}`,
      fix: INPUT_SHAPE_FIX,
    };
  }
  const fieldRejection = zodFieldRejection(schema, { label, path: '', seen: new Set() });
  if (fieldRejection) {
    return fieldRejection;
  }
  const converted = convertToJsonSchema(() => {
    const input = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' });
    z.toJSONSchema(schema, { target: 'draft-7', io: 'output' });
    return input;
  });
  if ('error' in converted) {
    return {
      problem: `${label} cannot be converted to JSON Schema (${converted.error})`,
      fix: 'use JSON-native types: ISO strings for dates, decimal strings for money, and no transforms',
    };
  }
  const { jsonSchema } = converted;
  if (jsonSchema.type !== 'object' || jsonSchema.oneOf || jsonSchema.anyOf || jsonSchema.allOf) {
    return {
      problem: `${label} must convert to a JSON Schema object without a top-level oneOf/anyOf/allOf`,
      fix: INPUT_SHAPE_FIX,
    };
  }
  return jsonFieldRejection(jsonSchema, label, '');
}

type ZodWalk = { label: InputLabel; path: string; seen: Set<z.core.$ZodType> };

function wrappedSchema(schema: z.core.$ZodType): z.core.$ZodType | null {
  if (
    schema instanceof z.core.$ZodOptional ||
    schema instanceof z.core.$ZodNullable ||
    schema instanceof z.core.$ZodDefault ||
    schema instanceof z.core.$ZodPrefault ||
    schema instanceof z.core.$ZodReadonly ||
    schema instanceof z.core.$ZodCatch ||
    schema instanceof z.core.$ZodNonOptional
  ) {
    return schema._zod.def.innerType;
  }
  return null;
}

function nestedSchemas(schema: z.core.$ZodType, path: string): [z.core.$ZodType, string][] {
  if (schema instanceof z.core.$ZodObject) {
    return Object.entries(schema._zod.def.shape).map(([key, child]) => [
      child,
      childPath(path, key),
    ]);
  }
  if (schema instanceof z.core.$ZodArray) {
    return [[schema._zod.def.element, `${path}[]`]];
  }
  if (schema instanceof z.core.$ZodUnion) {
    return schema._zod.def.options.map((option) => [option, path]);
  }
  if (schema instanceof z.core.$ZodIntersection) {
    return [
      [schema._zod.def.left, path],
      [schema._zod.def.right, path],
    ];
  }
  if (schema instanceof z.core.$ZodTuple) {
    const { items, rest } = schema._zod.def;
    const entries = items.map((item, index): [z.core.$ZodType, string] => [
      item,
      `${path}[${index}]`,
    ]);
    return rest ? [...entries, [rest, `${path}[]`]] : entries;
  }
  return [];
}

function zodFieldRejection(schema: z.core.$ZodType, walk: ZodWalk): Rejection | null {
  if (walk.seen.has(schema)) {
    return null;
  }
  walk.seen.add(schema);
  const field = fieldLabel(walk.label, walk.path);
  const inner = wrappedSchema(schema);
  if (inner) {
    return zodFieldRejection(inner, walk);
  }
  if (schema instanceof z.core.$ZodNumber && schema._zod.def.coerce !== true) {
    return {
      problem: `${field} is a z.number()`,
      fix: 'use z.coerce.number() - models send numbers as strings ("50")',
    };
  }
  if (schema instanceof z.core.$ZodPipe || schema instanceof z.core.$ZodTransform) {
    return {
      problem: `${field} transforms its value`,
      fix: 'a model only sees the pre-transform shape; accept plain data and convert it in the handler',
    };
  }
  if (schema instanceof z.core.$ZodDate) {
    return {
      problem: `${field} is a z.date()`,
      fix: 'models send JSON; use z.iso.date() or z.iso.datetime()',
    };
  }
  for (const [child, path] of nestedSchemas(schema, walk.path)) {
    const rejection = zodFieldRejection(child, { ...walk, path });
    if (rejection) {
      return rejection;
    }
  }
  return null;
}

type JsonSchemaNode = z.core.JSONSchema._JSONSchema;

function isNullSchema(node: JsonSchemaNode): boolean {
  return typeof node === 'object' && node.type === 'null';
}

function isBound(value: unknown): boolean {
  return typeof value === 'number' && Math.abs(value) < Number.MAX_SAFE_INTEGER;
}

function jsonFieldRejection(
  node: JsonSchemaNode,
  label: SchemaLabel,
  path: string,
): Rejection | null {
  const field = fieldLabel(label, path);
  if (typeof node === 'boolean') {
    return node ? untypedRejection(field) : null;
  }
  if (node.$ref !== undefined) {
    return {
      problem: `${field} is recursive`,
      fix: 'flatten the shape; a tool schema must be a finite tree',
    };
  }
  const branches = [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])];
  if (branches.length > 0) {
    return firstRejection(
      branches.filter((branch) => !isNullSchema(branch)),
      (branch) => jsonFieldRejection(branch, label, path),
    );
  }
  if (node.const !== undefined || node.enum !== undefined) {
    return null;
  }
  if (Array.isArray(node.type)) {
    return firstRejection(
      node.type.filter((type) => type !== 'null'),
      (type) => jsonFieldRejection({ ...node, type }, label, path),
    );
  }
  switch (node.type) {
    case 'string':
    case 'number':
    case 'integer':
      return label === 'outputSchema' ? null : unboundedRejection(node, field);
    case 'array':
      return arrayRejection(node, label, path);
    case 'object':
      return objectRejection(node, label, path);
    case 'boolean':
    case 'null':
      return null;
    default:
      return untypedRejection(field);
  }
}

function unboundedRejection(node: z.core.JSONSchema.JSONSchema, field: string): Rejection | null {
  if (node.type === 'string') {
    return node.maxLength !== undefined ||
      (node.format !== undefined && FIXED_WIDTH_STRING_FORMATS.has(node.format))
      ? null
      : {
          problem: `${field} is a string without a maximum length`,
          fix: 'add .max(n); only an enum, a UUID or an ISO date, time or datetime may leave it out',
        };
  }
  return (isBound(node.minimum) || isBound(node.exclusiveMinimum)) &&
    (isBound(node.maximum) || isBound(node.exclusiveMaximum))
    ? null
    : {
        problem: `${field} is a number without both a lower and an upper bound`,
        fix: 'add .min() and .max() so a model cannot send an unbounded value',
      };
}

function untypedRejection(field: string): Rejection {
  return {
    problem: `${field} accepts any value`,
    fix: 'replace z.any()/z.unknown() with a concrete, bounded type',
  };
}

function arrayRejection(
  node: z.core.JSONSchema.JSONSchema,
  label: SchemaLabel,
  path: string,
): Rejection | null {
  if (label !== 'outputSchema' && node.maxItems === undefined) {
    return {
      problem: `${fieldLabel(label, path)} is an array without a maximum length`,
      fix: 'add .max(n)',
    };
  }
  const items = [node.items, node.additionalItems]
    .flat()
    .filter((item): item is JsonSchemaNode => item !== undefined);
  return firstRejection(items, (item) => jsonFieldRejection(item, label, `${path}[]`));
}

function objectRejection(
  node: z.core.JSONSchema.JSONSchema,
  label: SchemaLabel,
  path: string,
): Rejection | null {
  const field = fieldLabel(label, path);
  if (node.properties === undefined) {
    return {
      problem: `${field} is a free-form map`,
      fix: 'declare its keys with z.object({...}) instead of z.record()',
    };
  }
  if (node.additionalProperties !== undefined && node.additionalProperties !== false) {
    return {
      problem: `${field} accepts undeclared keys`,
      fix: 'drop .loose()/.catchall() and declare every key',
    };
  }
  return firstRejection(Object.entries(node.properties), ([key, child]) =>
    jsonFieldRejection(child, label, childPath(path, key)),
  );
}

function firstRejection<T>(
  items: readonly T[],
  check: (item: T) => Rejection | null,
): Rejection | null {
  for (const item of items) {
    const rejection = check(item);
    if (rejection) {
      return rejection;
    }
  }
  return null;
}

export function outputSchemaRejection({ outputSchema, redact }: McpToolContract): Rejection | null {
  if (!(outputSchema instanceof z.core.$ZodObject)) {
    return {
      problem: `outputSchema must be a top-level z.object, not ${describeSchema(outputSchema)}`,
      fix: 'wrap the result in an object; redact.allow names its top-level keys',
    };
  }
  const converted = convertToJsonSchema(() =>
    z.toJSONSchema(outputSchema, { target: 'draft-7', io: 'output' }),
  );
  if ('error' in converted) {
    return {
      problem: `outputSchema cannot be converted to JSON Schema (${converted.error})`,
      fix: 'outputs are JSON: return ISO strings for dates, decimal strings for money, and no transforms',
    };
  }
  const passThrough = jsonFieldRejection(converted.jsonSchema, 'outputSchema', '');
  if (passThrough) {
    return passThrough;
  }
  const allow: readonly string[] = Array.isArray(redact?.allow) ? redact.allow : [];
  if (allow.length === 0) {
    return {
      problem: 'redact.allow is empty',
      fix: 'list the top-level output keys that may leave the kernel',
    };
  }
  const shape = outputSchema._zod.def.shape;
  const undeclared = allow.find((key) => !Object.hasOwn(shape, key));
  if (undeclared !== undefined) {
    return {
      problem: `redact.allow key "${undeclared}" is not in outputSchema`,
      fix: 'allow only keys the output schema declares',
    };
  }
  const notAllowed = (redact.personal ?? []).find((key) => !allow.includes(key));
  if (notAllowed !== undefined) {
    return {
      problem: `redact.personal key "${notAllowed}" is not in redact.allow`,
      fix: 'a personal key must also be allowed; list it in both or drop it from personal',
    };
  }
  return null;
}
