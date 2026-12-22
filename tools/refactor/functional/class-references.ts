import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import type { Edit } from '../project.js';
import { type ClassModel, refusal } from './class-model.js';

export type References = {
  constructions: ts.NewExpression[];
  specifiers: (ts.ImportSpecifier | ts.ExportSpecifier)[];
  typed: Set<ts.SourceFile>;
};

function nodeAt(file: ts.SourceFile, position: number): ts.Node {
  const visit = (node: ts.Node): ts.Node =>
    ts.forEachChild(node, (child) =>
      child.getStart(file) <= position && position < child.end ? visit(child) : undefined,
    ) ?? node;
  return visit(file);
}

const where = ({ project }: ClassModel, node: ts.Node) => {
  const file = node.getSourceFile();
  const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
  return `${project.rel(file.fileName)}:${line + 1}`;
};

function assertOnlyInside({ name, project }: ClassModel) {
  const edge = '[^[:alnum:]_$]';
  const pattern = `(new|extends|instanceof|typeof) ${name}(${edge}|$)|(^|${edge})${name}[.]`;
  const found = spawnSync(
    'git',
    ['grep', '--full-name', '-lE', pattern, '--', ':/*.ts', ':/*.tsx', ':/*.mts', ':/*.hbs', ':!.'],
    { cwd: project.root, encoding: 'utf8' },
  );
  const [first] = found.stdout.split('\n').filter((path) => path !== '');
  if (first) {
    throw refusal(`another package uses the class: ${first}`);
  }
}

export function referencesOf(model: ClassModel): References {
  const { declaration, file, name, project } = model;
  assertOnlyInside(model);
  const position = declaration.name?.getStart(file) ?? 0;
  const found = project.service.findReferences(file.fileName, position) ?? [];
  const nodes = found
    .flatMap((group) => group.references)
    .map((item) => nodeAt(project.source(item.fileName), item.textSpan.start))
    .filter((node) => node !== declaration.name);
  const references: References = { constructions: [], specifiers: [], typed: new Set() };
  for (const node of new Set(nodes)) {
    const { parent } = node;
    const isSpecifier = ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent);
    const isAlias = !ts.isIdentifier(node) || node.text !== name;
    if (isAlias || (isSpecifier && parent.propertyName)) {
      throw refusal(`renamed at ${where(model, node)}`);
    }
    if (isSpecifier) {
      references.specifiers.push(parent);
    } else if (ts.isNewExpression(parent) && parent.expression === node) {
      references.constructions.push(parent);
    } else if (ts.isPartOfTypeNode(node) && !ts.isTypeQueryNode(parent)) {
      references.typed.add(node.getSourceFile());
    } else {
      throw refusal(`used as a value at ${where(model, node)}`);
    }
  }
  return references;
}

const isFreshObject = (node: ts.Expression | undefined) =>
  node !== undefined && ts.isObjectLiteralExpression(node) && !node.properties.some(ts.isAccessor);

export const takesFreshObjects = ({ constructions }: References) =>
  constructions.every((node) => isFreshObject(node.arguments?.[0]));

export function constructionEdits(
  model: ClassModel,
  node: ts.NewExpression,
  argumentNames: readonly string[] | undefined,
): Edit[] {
  const file = node.getSourceFile();
  const values = node.arguments;
  if (!values || node.typeArguments || values.some(ts.isSpreadElement)) {
    throw refusal(`unusual construction at ${where(model, node)}`);
  }
  const callee = {
    start: node.getStart(file),
    end: node.expression.end,
    text: model.factory,
  };
  if (!argumentNames) {
    return [callee];
  }
  const [first] = values;
  const last = values.at(-1);
  if (!first || !last) {
    return [callee, { start: values.pos, end: values.pos, text: '{}' }];
  }
  const keyed = values.flatMap((value, index): Edit[] => {
    const start = value.getStart(file);
    const isSame = ts.isIdentifier(value) && value.text === argumentNames[index];
    const key = isSame ? '' : `${argumentNames[index]}: `;
    const text = `${value === first ? '{ ' : ''}${key}`;
    return text === '' ? [] : [{ start, end: start, text }];
  });
  return [callee, ...keyed, { start: last.end, end: last.end, text: ' }' }];
}

export function specifierEdit(
  model: ClassModel,
  references: References,
  specifier: ts.ImportSpecifier | ts.ExportSpecifier,
): Edit[] {
  const file = specifier.getSourceFile();
  const clause = specifier.parent.parent;
  const isTypeOnly =
    specifier.isTypeOnly ||
    (ts.isImportClause(clause) && clause.phaseModifier === ts.SyntaxKind.TypeKeyword) ||
    (ts.isExportDeclaration(clause) && clause.isTypeOnly);
  if (isTypeOnly) {
    return [];
  }
  const isBuilt = references.constructions.some((node) => node.getSourceFile() === file);
  const isExport = ts.isExportSpecifier(specifier);
  const names = [
    ...(isExport || isBuilt ? [model.factory] : []),
    ...(isExport || references.typed.has(file) ? [`type ${model.name}`] : []),
  ];
  const text = names.length > 0 ? names.join(', ') : `type ${model.name}`;
  return [{ start: specifier.getStart(file), end: specifier.end, text }];
}
