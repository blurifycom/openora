import ts from 'typescript';
import { type Edit, type Project, applyEdits } from '../project.js';
import { type Renames, isRefusal } from './class-model.js';
import { type FileEdits, classToFactory } from './class-to-factory.js';
import { letsToConsts } from './let-to-const.js';
import { loopsToArrays } from './loop-to-array.js';
import type { FunctionalRule, Proposal } from './proposal.js';
import { sortsToCopies } from './sort-to-copy.js';

export type Outcome = { rule: FunctionalRule; path: string; name: string; refusal?: string };

const FINDERS = [loopsToArrays, letsToConsts, sortsToCopies];

type Convertible = Proposal & { variants: Edit[][] };
const isConvertible = (item: Proposal): item is Convertible => 'variants' in item;

function firstError(project: Project, path: string) {
  const { service } = project;
  const [error] = [
    ...service.getSyntacticDiagnostics(path),
    ...service.getSemanticDiagnostics(path),
  ].filter((item) => item.category === ts.DiagnosticCategory.Error);
  return error && ts.flattenDiagnosticMessageText(error.messageText, ' ').slice(0, 160);
}

function proposalsIn(project: Project, path: string) {
  const file = project.source(path);
  const checker = project.program().getTypeChecker();
  return FINDERS.flatMap((find) => find(file, checker)).sort(
    (left, right) => right.start - left.start,
  );
}

const isApart = (left: Edit[], right: Edit[]) =>
  left.every((one) => right.every((two) => one.end <= two.start || two.end <= one.start));

function chosen(proposals: readonly Proposal[], refused: ReadonlySet<string>) {
  return proposals.filter(isConvertible).reduce<Convertible[]>((kept, item) => {
    const isFree = kept.every((other) => isApart(item.variants[0] ?? [], other.variants[0] ?? []));
    return isFree && !refused.has(keyOf(item)) ? [...kept, item] : kept;
  }, []);
}

const keyOf = ({ end, name, rule, start }: Proposal) => `${rule}:${name}:${end - start}`;

function tryVariants(project: Project, path: string, item: Convertible): Outcome {
  const before = project.read(path);
  const { name, rule } = item;
  let refusal: string | undefined;
  for (const edits of item.variants) {
    project.write(path, applyEdits(before, edits));
    const error = firstError(project, path);
    if (!error) {
      return { rule, path, name };
    }
    refusal ??= `does not typecheck: ${error}`;
  }
  project.write(path, before);
  return { rule, path, name, refusal };
}

const asRefused = (path: string, item: Proposal): Outcome[] =>
  'refusal' in item ? [{ rule: item.rule, path, name: item.name, refusal: item.refusal }] : [];

function convertPass(project: Project, path: string, refused: Set<string>): Outcome[] {
  const items = chosen(proposalsIn(project, path), refused);
  if (items.length === 0) {
    return [];
  }
  const before = project.read(path);
  const all = items.flatMap((item) => item.variants[0] ?? []);
  project.write(path, applyEdits(before, all));
  if (!firstError(project, path)) {
    return items.map(({ name, rule }) => ({ rule, path, name }));
  }
  project.write(path, before);
  return items.map((item) => {
    const outcome = tryVariants(project, path, item);
    if (outcome.refusal) {
      refused.add(keyOf(item));
    }
    return outcome;
  });
}

export function convertStatements(project: Project, path: string): Outcome[] {
  const refused = new Set<string>();
  const outcomes: Outcome[] = [];
  let pass = convertPass(project, path, refused);
  while (pass.length > 0) {
    outcomes.push(...pass);
    pass = convertPass(project, path, refused);
  }
  return [...outcomes, ...proposalsIn(project, path).flatMap((item) => asRefused(path, item))];
}

function writeAll(project: Project, files: readonly FileEdits[]) {
  const before = files.map(({ path }) => ({ path, text: project.read(path) }));
  files.forEach(({ path, edits }) => project.write(path, applyEdits(project.read(path), edits)));
  return () => before.forEach(({ path, text }) => project.write(path, text));
}

function convertClass(project: Project, declaration: ts.ClassDeclaration, renames: Renames) {
  try {
    const files = classToFactory(project, declaration, renames);
    const undo = writeAll(project, files);
    const errors = files.flatMap(({ path }) => {
      const error = firstError(project, path);
      return error ? [`${project.rel(path)} does not typecheck: ${error}`] : [];
    });
    if (errors.length > 0) {
      undo();
    }
    return errors[0];
  } catch (error) {
    if (isRefusal(error)) {
      return error.message;
    }
    throw error;
  }
}

const isErrorClass = (node: ts.ClassDeclaration) =>
  node.heritageClauses?.some((clause) =>
    clause.types.some((type) => /(?:Error|Refusal|Refused)$/.test(type.expression.getText())),
  ) ?? false;

export function convertClasses(project: Project, path: string, renames: Renames = {}): Outcome[] {
  const namesOf = () =>
    project
      .source(path)
      .statements.filter(ts.isClassDeclaration)
      .filter((node) => !isErrorClass(node));
  return namesOf().flatMap(({ name }): Outcome[] => {
    const current = namesOf().find((node) => node.name?.text === name?.text);
    return current
      ? [
          {
            rule: 'no-class',
            path,
            name: name?.text ?? 'default',
            refusal: convertClass(project, current, renames),
          },
        ]
      : [];
  });
}
