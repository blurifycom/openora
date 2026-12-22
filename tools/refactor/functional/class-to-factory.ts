import ts from 'typescript';
import { DEPS, type Method } from '../class-shape.js';
import { type Edit, type Project, applyEdits, statementNames } from '../project.js';
import { type Bag, bagOf, publicFields } from './class-bag.js';
import {
  type ClassModel,
  type Renames,
  classModel,
  isPublic,
  isThis,
  refusal,
} from './class-model.js';
import {
  type References,
  constructionEdits,
  referencesOf,
  specifierEdit,
  takesFreshObjects,
} from './class-references.js';
import { everyNodeOf } from './proposal.js';

export type FileEdits = { path: string; edits: Edit[] };

const within = (outer: ts.Node, node: ts.Node) =>
  ts.findAncestor(node, (item) => item === outer) !== undefined;

function memberEdits(
  model: ClassModel,
  node: ts.PropertyAccessExpression,
  isFlat: boolean,
): Edit[] {
  const { file, functionOf, methods, needsDeps } = model;
  const member = node.name.text;
  const start = node.getStart(file);
  const method = methods.get(member);
  if (!method) {
    const target = isFlat && member === DEPS ? DEPS : `${DEPS}.${member}`;
    return [{ start, end: node.name.end, text: target }];
  }
  const argument = needsDeps.has(member) ? DEPS : '';
  if (ts.isGetAccessorDeclaration(method.node)) {
    return [{ start, end: node.name.end, text: `${functionOf(member)}(${argument})` }];
  }
  const call = node.parent as ts.CallExpression;
  const open = call.arguments.pos;
  const separator = argument && call.arguments.length > 0 ? ', ' : '';
  return [
    { start, end: node.name.end, text: functionOf(member) },
    { start: open, end: open, text: `${argument}${separator}` },
  ];
}

function thisEdits(model: ClassModel, isFlat: boolean): Edit[] {
  const accesses = everyNodeOf(
    model.declaration,
    (node): node is ts.PropertyAccessExpression =>
      ts.isPropertyAccessExpression(node) && isThis(node.expression),
  );
  return accesses.flatMap((node): Edit[] => {
    const isInCtor = model.ctor && within(model.ctor, node);
    return isInCtor
      ? [{ start: node.getStart(model.file), end: node.name.end, text: node.name.text }]
      : memberEdits(model, node, isFlat);
  });
}

const renderer = (file: ts.SourceFile, edits: readonly Edit[]) => (node: ts.Node) => {
  const start = node.getStart(file);
  const inside = edits
    .filter((edit) => edit.start >= start && edit.end <= node.end)
    .map((edit) => ({ ...edit, start: edit.start - start, end: edit.end - start }));
  return applyEdits(node.getText(file), inside);
};

function plainFunction(
  { functionOf, needsDeps }: ClassModel,
  { name, node }: Method,
  depsType: string,
  render: (node: ts.Node) => string,
) {
  const types = node.typeParameters ? `<${node.typeParameters.map(render).join(', ')}>` : '';
  const parameters = [
    ...(needsDeps.has(name) ? [`${DEPS}: ${depsType}`] : []),
    ...node.parameters.map(render),
  ];
  const isAsync = ts.getModifiers(node)?.some((item) => item.kind === ts.SyntaxKind.AsyncKeyword);
  const star = ts.isMethodDeclaration(node) && node.asteriskToken ? '*' : '';
  const returns = node.type ? `: ${render(node.type)}` : '';
  const head = `${isAsync ? 'async ' : ''}function${star} ${functionOf(name)}${types}`;
  return `${head}(${parameters.join(', ')})${returns} ${node.body ? render(node.body) : '{}'}`;
}

function parameterOf(
  { checker }: ClassModel,
  node: ts.ParameterDeclaration,
  taken: ReadonlySet<string>,
) {
  const isPattern = !ts.isIdentifier(node.name);
  const name = isPattern ? 'input' : node.name.getText();
  if (taken.has(name)) {
    throw refusal(`parameter ${name} hides a function, pass --rename for it`);
  }
  const type =
    node.type?.getText() ??
    checker.typeToString(
      checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(node)),
      node,
      ts.TypeFormatFlags.NoTruncation,
    );
  const rest = node.dotDotDotToken ? '...' : '';
  const optional = node.initializer || node.questionToken ? '?' : '';
  return { name, declared: `${rest}${name}${optional}: ${type}`, passed: `${rest}${name}` };
}

function wrapper(model: ClassModel, { name, node }: Method, bag: Bag) {
  const { functionOf, needsDeps } = model;
  const target = functionOf(name);
  const argument = needsDeps.has(name) ? [bag.name] : [];
  if (ts.isGetAccessorDeclaration(node)) {
    return `get ${name}() {\nreturn ${target}(${argument.join('')});\n}`;
  }
  if (node.type && ts.isTypePredicateNode(node.type)) {
    throw refusal(`method ${name} is a type guard`);
  }
  if (argument.length === 0) {
    return target === name ? name : `${name}: ${target}`;
  }
  const parameters = node.parameters.map((item) =>
    parameterOf(model, item, new Set([target, bag.name])),
  );
  if (new Set(parameters.map((item) => item.name)).size !== parameters.length) {
    throw refusal(`method ${name} destructures more than one parameter`);
  }
  const generics = node.typeParameters
    ? `<${node.typeParameters.map((item) => item.getText()).join(', ')}>`
    : '';
  const passedTypes = node.typeParameters
    ? `<${node.typeParameters.map((item) => item.name.text).join(', ')}>`
    : '';
  const declared = parameters.map((item) => item.declared).join(', ');
  const passed = [...argument, ...parameters.map((item) => item.passed)].join(', ');
  return `${name}: ${generics}(${declared}) => ${target}${passedTypes}(${passed})`;
}

function portCheck({ checker, declaration }: ClassModel, names: readonly string[]) {
  const ports = (declaration.heritageClauses ?? []).flatMap((clause) => [...clause.types]);
  if (ports.length === 0) {
    return '';
  }
  const known = new Set(
    ports.flatMap((port) =>
      checker
        .getTypeAtLocation(port)
        .getProperties()
        .map((item) => item.name),
    ),
  );
  const isWider = names.some((name) => !known.has(name));
  const types = [
    ...ports.map((port) => port.getText()),
    ...(isWider ? ['Record<string, unknown>'] : []),
  ];
  return ` satisfies ${types.join(' & ')}`;
}

function moduleText(model: ClassModel, edits: readonly Edit[], bag: Bag, isTyped: boolean) {
  const { ctor, declaration, factory, file, methods, name } = model;
  const render = renderer(file, edits);
  const isExported = ts
    .getModifiers(declaration)
    ?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword);
  const exported = isExported ? 'export ' : '';
  const open = [...methods.values()].filter(({ node }) => isPublic(node));
  const fields = publicFields(model);
  if (fields.length > 0 && bag.isFlat) {
    throw refusal('its deps are public');
  }
  const members = [
    ...fields.map((field) => `${field}: ${bag.name}.${field}`),
    ...open.map((method) => wrapper(model, method, bag)),
  ];
  const check = portCheck(model, [...fields, ...open.map((method) => method.name)]);
  const body = [...bag.body, `return {\n${members.join(',\n')},\n}${check};`];
  const parameters = ctor ? bag.parameters : '';
  return [
    ...bag.types,
    ...[...methods.values()].map((method) => plainFunction(model, method, bag.depsType, render)),
    `${exported}function ${factory}(${parameters}) {\n${body.join('\n')}\n}`,
    ...(isExported || isTyped ? [`${exported}type ${name} = ReturnType<typeof ${factory}>;`] : []),
  ].join('\n\n');
}

function assertTypesAreNew({ file }: ClassModel, bag: Bag) {
  const declared = new Set(file.statements.flatMap(statementNames));
  const clash = bag.types
    .map((type) => type.split(' ')[1] ?? '')
    .find((name) => declared.has(name));
  if (clash) {
    throw refusal(`type ${clash} is already declared`);
  }
}

function editsPerFile(model: ClassModel, references: References, bag: Bag) {
  const perFile = new Map<ts.SourceFile, Edit[]>();
  const add = (file: ts.SourceFile, edits: Edit[]) =>
    perFile.set(file, [...(perFile.get(file) ?? []), ...edits]);
  references.constructions.forEach((node) =>
    add(node.getSourceFile(), constructionEdits(model, node, bag.argumentNames)),
  );
  references.specifiers.forEach((specifier) =>
    add(specifier.getSourceFile(), specifierEdit(model, references, specifier)),
  );
  return perFile;
}

export function classToFactory(
  project: Project,
  declaration: ts.ClassDeclaration,
  renames: Renames = {},
): FileEdits[] {
  const model = classModel(project, declaration, renames);
  const { file } = model;
  const references = referencesOf(model);
  const isFlat = model.fields.some((field) => field.name === DEPS);
  const own = thisEdits(model, isFlat);
  const bag = bagOf(model, renderer(file, own), takesFreshObjects(references));
  if (isFlat && !bag.isFlat) {
    throw refusal('it keeps deps next to fields set in the constructor');
  }
  assertTypesAreNew(model, bag);
  const perFile = editsPerFile(model, references, bag);
  const home = perFile.get(file) ?? [];
  const start = declaration.getStart(file);
  const isInside = (edit: Edit) => edit.start >= start && edit.end <= declaration.end;
  const isTyped = references.typed.has(file);
  const text = moduleText(model, [...own, ...home.filter(isInside)], bag, isTyped);
  perFile.set(file, [
    ...home.filter((edit) => !isInside(edit)),
    { start, end: declaration.end, text },
  ]);
  return [...perFile].map(([from, edits]) => ({ path: from.fileName, edits }));
}
