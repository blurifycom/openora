import ts from 'typescript';
import { factoryText } from './class-factory.js';
import {
  type ClassPlan,
  DEPS,
  type Method,
  classShape,
  fieldsOf,
  membersOf,
  nameCollisions,
  withoutInlineImports,
} from './class-shape.js';
import { type Rewrite, functionName, renderNode } from './class-usage.js';
import { portFactoryText } from './port-factory.js';
import { type Edit, type Project, applyEdits, relativeSpecifier } from './project.js';

function hasModifier(node: Method['node'], kind: ts.SyntaxKind) {
  return ts.getModifiers(node)?.some((item) => item.kind === kind) ?? false;
}

function renderMethod(rewrite: Rewrite, { name, node }: Method) {
  const { from, plan, shape } = rewrite;
  const render = (item: ts.Node) => renderNode(rewrite, item);
  const types = node.typeParameters
    ? `<${node.typeParameters.map((item) => item.getText(from)).join(', ')}>`
    : '';
  const parameters = [
    ...(shape.needsDeps.has(name) ? [`${DEPS}: ${plan.deps}`] : []),
    ...node.parameters.map(render),
  ];
  const returns = node.type ? `: ${render(node.type)}` : '';
  const exported = hasModifier(node, ts.SyntaxKind.PrivateKeyword) ? '' : 'export ';
  const async = hasModifier(node, ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
  const star = ts.isMethodDeclaration(node) && node.asteriskToken ? '*' : '';
  const signature = `${functionName(rewrite, name)}${types}(${parameters.join(', ')})${returns}`;
  return `${exported}${async}function${star} ${signature} ${node.body ? render(node.body) : '{}'}`;
}

function renderClass(rewrite: Rewrite) {
  const { from, plan, shape } = rewrite;
  const { checker, construction, declaration, methods } = shape;
  const bag = fieldsOf(declaration, from, checker).map(
    (item) => `${item.name}${item.isOptional ? '?' : ''}: ${item.type};`,
  );
  const render = (node: ts.Node) => renderNode(rewrite, node);
  const constants = membersOf(declaration, from).constants.map((node) => {
    const name = node.name.getText(from);
    return `export const ${name}${from.text.slice(node.name.end, node.end)}`;
  });
  const factory =
    construction.kind === 'factory'
      ? [factoryText(declaration, from, plan.deps, construction.name, render)]
      : [];
  return [
    ...constants,
    `export type ${plan.deps} = {\n${bag.join('\n')}\n};`,
    ...factory,
    ...[...methods.values()].map((method) => renderMethod(rewrite, method)),
    ...(plan.port ? [portFactoryText(shape, plan)] : []),
  ].join('\n\n');
}

function keptImports(existing: ts.ImportDeclaration, from: ts.SourceFile, className: string) {
  const bindings = existing.importClause?.namedBindings;
  const elements = bindings && ts.isNamedImports(bindings) ? bindings.elements : [];
  const isTypeImport = existing.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
  return elements
    .filter((element) => (element.propertyName ?? element.name).text !== className)
    .map(
      (element) => `${isTypeImport && !element.isTypeOnly ? 'type ' : ''}${element.getText(from)}`,
    );
}

function classImport({ from, plan }: Rewrite) {
  const mention = new RegExp(`\\b${plan.class}\\b`);
  return from.statements.find(
    (statement): statement is ts.ImportDeclaration =>
      ts.isImportDeclaration(statement) &&
      mention.test(statement.importClause?.getText(from) ?? ''),
  );
}

function importFix({ from, plan, shape, used }: Rewrite, existing?: ts.ImportDeclaration): Edit[] {
  const names = [...used].sort(
    (left, right) => Number(left.startsWith('type ')) - Number(right.startsWith('type ')),
  );
  if (!existing) {
    const specifier = relativeSpecifier(from.fileName, shape.path);
    const line = `import { ${names.join(', ')} } from '${specifier}';\n`;
    return names.length > 0 ? [{ start: 0, end: 0, text: line }] : [];
  }
  const all = [...new Set([...keptImports(existing, from, plan.class), ...names])];
  const source = existing.moduleSpecifier.getText(from);
  const text = all.length > 0 ? `import { ${all.join(', ')} } from ${source};` : '';
  return [{ start: existing.getStart(from), end: existing.end, text }];
}

function rewriteFile(rewrite: Rewrite) {
  const { from, shape } = rewrite;
  const edits = from.statements
    .map((statement) => ({
      start: statement.getStart(from),
      end: statement.end,
      text: statement === shape.declaration ? renderClass(rewrite) : renderNode(rewrite, statement),
    }))
    .filter((edit) => edit.text !== from.text.slice(edit.start, edit.end));
  if (from === shape.file) {
    const { text, imports } = withoutInlineImports(applyEdits(from.text, edits));
    return [{ path: from.fileName, text: [...imports, text].join('\n') }];
  }
  const existing = classImport(rewrite);
  if (edits.length === 0 && !existing) {
    return [];
  }
  const text = applyEdits(from.text, [...edits, ...importFix(rewrite, existing)]);
  return [{ path: from.fileName, text }];
}

export function classToFunctions(project: Project, plan: ClassPlan) {
  const shape = classShape(project, plan);
  const problems = nameCollisions(shape, plan);
  const members = [...shape.methods.keys()].join('|');
  const mentioned = new RegExp(`\\b${plan.class}\\b|\\.(?:${members})\\b`);
  const rewritten = project
    .sources()
    .filter((from) => mentioned.test(from.text))
    .flatMap((from) => rewriteFile({ project, plan, shape, problems, from, used: new Set() }));
  if (problems.length > 0) {
    throw new Error(`${plan.class} needs a decision first:\n${problems.join('\n')}`);
  }
  rewritten.forEach((item) => project.write(item.path, item.text));
}
