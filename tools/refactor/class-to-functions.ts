import ts from 'typescript';
import {
  type Edit,
  type Project,
  applyEdits,
  relativeSpecifier,
  statementNames,
} from './project.js';

export type ClassPlan = {
  file: string;
  class: string;
  deps: string;
  rename?: Record<string, string>;
};

type Field = { name: string; type: string; isOptional: boolean };
type MethodNode = ts.MethodDeclaration | ts.GetAccessorDeclaration;
type Method = { name: string; node: MethodNode };
type Construction =
  | { kind: 'object' }
  | { kind: 'positional'; names: string[] }
  | { kind: 'factory'; name: string };
type Shape = {
  declaration: ts.ClassDeclaration;
  symbol: ts.Symbol;
  methods: Map<string, Method>;
  needsDeps: Set<string>;
  construction: Construction;
};

const DEPS = 'deps';

function membersOf(declaration: ts.ClassDeclaration, file: ts.SourceFile) {
  const unsupported = declaration.members.filter(
    (member) =>
      !ts.isMethodDeclaration(member) &&
      !ts.isGetAccessorDeclaration(member) &&
      !ts.isConstructorDeclaration(member) &&
      !ts.isPropertyDeclaration(member),
  );
  if (unsupported.length > 0) {
    throw new Error(`unsupported member: ${unsupported[0]?.getText(file).slice(0, 80)}`);
  }
  const isImplementation = (member: ts.ClassElement): member is MethodNode =>
    (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) &&
    member.body !== undefined;
  return {
    methods: declaration.members.filter(isImplementation),
    ctor: declaration.members.find(ts.isConstructorDeclaration),
    fields: declaration.members.filter(ts.isPropertyDeclaration),
  };
}

function usesThis(node: ts.Node, visit: (access: ts.Node) => boolean): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword) {
    return visit(node.parent);
  }
  return ts.forEachChild(node, (child) => usesThis(child, visit)) ?? false;
}

function methodsNeedingDeps(methods: Map<string, Method>) {
  const needs = new Set<string>();
  let size = -1;
  while (size !== needs.size) {
    size = needs.size;
    for (const { name, node } of methods.values()) {
      const isDependent = usesThis(node, (access) => {
        const member = ts.isPropertyAccessExpression(access) ? access.name.text : undefined;
        return member === undefined || !methods.has(member) || needs.has(member);
      });
      if (isDependent) {
        needs.add(name);
      }
    }
  }
  return needs;
}

function fieldsOf(declaration: ts.ClassDeclaration, file: ts.SourceFile, checker: ts.TypeChecker) {
  const { ctor, fields } = membersOf(declaration, file);
  const typeText = (node: ts.ParameterDeclaration | ts.PropertyDeclaration) =>
    node.type?.getText(file) ??
    checker.typeToString(checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.NoTruncation);
  const own = fields.map(
    (node): Field => ({
      name: node.name.getText(file),
      type: typeText(node),
      isOptional: node.questionToken !== undefined,
    }),
  );
  const promoted = (ctor?.parameters ?? [])
    .filter((node) => (ts.getModifiers(node) ?? []).length > 0)
    .map(
      (node): Field => ({
        name: node.name.getText(file),
        type: typeText(node),
        isOptional: node.questionToken !== undefined,
      }),
    );
  return [...promoted, ...own];
}

function constructionOf(
  declaration: ts.ClassDeclaration,
  file: ts.SourceFile,
  depsName: string,
): Construction {
  const { ctor, fields } = membersOf(declaration, file);
  const parameters = ctor?.parameters ?? [];
  const statements = ctor?.body?.statements ?? [];
  const hasInitializers = fields.some((field) => field.initializer);
  const factory: Construction = { kind: 'factory', name: `create${depsName}` };
  const isPromoted = (node: ts.ParameterDeclaration) =>
    (ts.getModifiers(node) ?? []).length > 0 && !node.initializer;
  if (!hasInitializers && statements.length === 0 && parameters.every(isPromoted)) {
    return { kind: 'positional', names: parameters.map((node) => node.name.getText(file)) };
  }
  const [only] = parameters;
  const isBag = parameters.length === 1 && only && ts.isObjectBindingPattern(only.name);
  if (hasInitializers || !isBag) {
    return factory;
  }
  const bound = new Set(
    (only.name as ts.ObjectBindingPattern).elements
      .filter((element) => !element.initializer && !element.propertyName && !element.dotDotDotToken)
      .map((element) => element.name.getText(file)),
  );
  const assigned = statements.map((statement) => {
    const match = /^this\.(\w+) = (\w+);?$/.exec(statement.getText(file));
    return match && match[1] === match[2] && bound.has(match[1] ?? '') ? match[1] : undefined;
  });
  const isPlain = assigned.every(Boolean) && new Set(assigned).size === fields.length;
  return isPlain ? { kind: 'object' } : factory;
}

function importedNames({ importClause }: ts.ImportDeclaration) {
  const bindings = importClause?.namedBindings;
  const named = bindings && ts.isNamedImports(bindings) ? bindings.elements : [];
  return [importClause, ...named].flatMap((item) => (item?.name ? [item.name.text] : []));
}

function mirroredFieldRead(node: ts.Node) {
  if (
    !ts.isPropertyAccessExpression(node) ||
    node.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    ts.findAncestor(node, (parent) => ts.isArrowFunction(parent) || ts.isMethodDeclaration(parent))
  ) {
    return undefined;
  }
  const ctor = ts.findAncestor(node, ts.isConstructorDeclaration);
  const field = node.name.text;
  const isMirrored = ctor?.body?.statements.some(
    (statement) =>
      statement.end < node.pos &&
      new RegExp(`^this\\.${field} = ${field};?$`).test(statement.getText()),
  );
  return isMirrored ? field : undefined;
}

function readsSelf(ctor: ts.ConstructorDeclaration | undefined, name: string) {
  let isLate = false;
  const visit = (node: ts.Node, isInsideCallback: boolean) => {
    const isAssignmentTarget =
      node.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isPropertyAccessExpression(node.parent) &&
      ts.isBinaryExpression(node.parent.parent) &&
      node.parent.parent.left === node.parent;
    const isRead = node.kind === ts.SyntaxKind.ThisKeyword && !isAssignmentTarget;
    if (isRead && mirroredFieldRead(node.parent) === undefined) {
      if (!isInsideCallback) {
        throw new Error(`${name}: the constructor reads this before it is built`);
      }
      isLate = true;
    }
    ts.forEachChild(node, (child) => visit(child, isInsideCallback || ts.isArrowFunction(node)));
  };
  if (ctor?.body) {
    visit(ctor.body, false);
  }
  return isLate;
}

function factoryText(
  declaration: ts.ClassDeclaration,
  file: ts.SourceFile,
  depsName: string,
  name: string,
  render: (node: ts.Node) => string,
) {
  const { ctor, fields } = membersOf(declaration, file);
  const parameters = (ctor?.parameters ?? []).map((node) => {
    const modifiers = ts.getModifiers(node) ?? [];
    const start = modifiers.at(-1)?.end ?? node.getStart(file);
    return file.text.slice(start, node.end).trim();
  });
  const promoted = (ctor?.parameters ?? [])
    .filter((node) => (ts.getModifiers(node) ?? []).length > 0)
    .map((node) => node.name.getText(file));
  const initialized = fields
    .filter((field) => field.initializer)
    .map((field) => `${field.name.getText(file)}: ${field.initializer?.getText(file)}`);
  const before: string[] = [];
  const assigned: string[] = [];
  for (const statement of ctor?.body?.statements ?? []) {
    const isAssignment =
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(statement.expression.left) &&
      statement.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword;
    if (!isAssignment) {
      before.push(render(statement));
      continue;
    }
    const { left, right } = statement.expression as ts.BinaryExpression;
    const field = (left as ts.PropertyAccessExpression).name.text;
    const value = render(right);
    assigned.push(field === value ? field : `${field}: ${value}`);
  }
  const bag = `{ ${[...promoted, ...initialized, ...assigned].join(', ')} }`;
  const body = readsSelf(ctor, name)
    ? [...before, `const ${DEPS}: ${depsName} = ${bag};`, `return ${DEPS};`]
    : [...before, `return ${bag};`];
  return `export function ${name}(${parameters.join(', ')}): ${depsName} {\n${body.join('\n')}\n}`;
}

export function classToFunctions(project: Project, plan: ClassPlan) {
  const path = project.abs(plan.file);
  const file = project.source(path);
  const checker = project.program().getTypeChecker();
  const declaration = file.statements.find(
    (statement): statement is ts.ClassDeclaration =>
      ts.isClassDeclaration(statement) && statement.name?.text === plan.class,
  );
  const symbol = declaration?.name && checker.getSymbolAtLocation(declaration.name);
  if (!declaration || !symbol) {
    throw new Error(`${plan.file} has no class ${plan.class}`);
  }
  if (declaration.heritageClauses) {
    throw new Error(`${plan.class} implements a port or extends a class, it stays a class`);
  }
  const methods = new Map(
    membersOf(declaration, file).methods.map((node) => {
      const name = node.name.getText(file);
      return [name, { name, node }] as const;
    }),
  );
  const shape: Shape = {
    declaration,
    symbol,
    methods,
    needsDeps: methodsNeedingDeps(methods),
    construction: constructionOf(declaration, file, plan.deps),
  };
  const functionName = (method: string) => plan.rename?.[method] ?? method;
  const isGetter = (method: string) => {
    const node = methods.get(method)?.node;
    return node !== undefined && ts.isGetAccessorDeclaration(node);
  };
  const problems: string[] = [];
  const taken = new Set([
    ...file.statements.flatMap(statementNames),
    ...file.statements.filter(ts.isImportDeclaration).flatMap(importedNames),
  ]);
  [plan.deps, `create${plan.deps}`, ...[...methods.keys()].map(functionName)]
    .filter((name) => taken.has(name))
    .forEach((name) =>
      problems.push(`${plan.file} already declares "${name}", choose another name`),
    );
  const report = (node: ts.Node, message: string) => {
    const from = node.getSourceFile();
    const { line } = from.getLineAndCharacterOfPosition(node.getStart(from));
    problems.push(`${project.rel(from.fileName)}:${line + 1} ${message}`);
  };

  const isOurClass = (type: ts.Type): boolean =>
    type.symbol === shape.symbol || (type.isUnion() && type.types.some(isOurClass));

  function methodAccess(node: ts.Node) {
    if (!ts.isPropertyAccessExpression(node) || !methods.has(node.name.text)) {
      return undefined;
    }
    const isThis = node.expression.kind === ts.SyntaxKind.ThisKeyword;
    const isInside = isThis && ts.findAncestor(node, (parent) => parent === declaration);
    if (isInside) {
      return node;
    }
    return !isThis && isOurClass(checker.getTypeAtLocation(node.expression)) ? node : undefined;
  }

  function checkShadowing(node: ts.Node, name: string) {
    const found = checker.resolveName(name, node, ts.SymbolFlags.Value, true);
    const isAmbient = found?.declarations?.every(
      (item) => item.getSourceFile().isDeclarationFile || item.parent === undefined,
    );
    if (found && !isAmbient) {
      report(node, `"${name}" is already bound here, add a rename for it`);
    }
  }

  function rewriteFile(from: ts.SourceFile) {
    const used = new Set<string>();
    let isTypeUsed = false;
    const render = (node: ts.Node): string => {
      const replaced = replacement(node);
      if (replaced !== undefined) {
        return replaced;
      }
      const start = node.getStart(from);
      const children: ts.Node[] = [];
      ts.forEachChild(node, (child) => {
        children.push(child);
      });
      const edits = children
        .map((child) => ({ start: child.getStart(from), end: child.end, text: render(child) }))
        .filter((edit) => edit.text !== from.text.slice(edit.start, edit.end));
      return applyEdits(
        from.text.slice(start, node.end),
        edits.map(
          (edit): Edit => ({
            start: edit.start - start,
            end: edit.end - start,
            text: edit.text,
          }),
        ),
      );
    };

    const replacement = (node: ts.Node): string | undefined => {
      if (ts.isImportDeclaration(node)) {
        return from.text.slice(node.getStart(from), node.end);
      }
      if (ts.isExportSpecifier(node) && node.getText(from) === plan.class) {
        const factory = shape.construction.kind === 'factory' ? [shape.construction.name] : [];
        return [...factory, `type ${plan.deps}`].join(', ');
      }
      const mirrored = mirroredFieldRead(node);
      if (mirrored) {
        return mirrored;
      }
      const access = ts.isCallExpression(node) ? methodAccess(node.expression) : undefined;
      if (ts.isCallExpression(node) && access && !isGetter(access.name.text)) {
        const method = access.name.text;
        const name = functionName(method);
        if (node.questionDotToken || access.questionDotToken) {
          report(node, `optional call of ${method}`);
        }
        checkShadowing(node, name);
        used.add(name);
        const receiver =
          access.expression.kind === ts.SyntaxKind.ThisKeyword ? DEPS : render(access.expression);
        const args = [
          ...(shape.needsDeps.has(method) ? [receiver] : []),
          ...node.arguments.map(render),
        ];
        const types = node.typeArguments ? `<${node.typeArguments.map(render).join(', ')}>` : '';
        return `${name}${types}(${args.join(', ')})`;
      }
      const getter = methodAccess(node);
      if (getter && isGetter(getter.name.text)) {
        const name = functionName(getter.name.text);
        checkShadowing(node, name);
        used.add(name);
        const isOwn = getter.expression.kind === ts.SyntaxKind.ThisKeyword;
        const receiver = isOwn ? DEPS : render(getter.expression);
        return `${name}(${shape.needsDeps.has(getter.name.text) ? receiver : ''})`;
      }
      if (getter) {
        report(node, `${node.getText(from)} is passed as a value`);
      }
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        return ts.findAncestor(node, (parent) => parent === declaration) ? DEPS : undefined;
      }
      const isConstruction =
        ts.isNewExpression(node) &&
        checker.getSymbolAtLocation(node.expression) !== undefined &&
        isOurClass(checker.getTypeAtLocation(node));
      if (isConstruction) {
        return renderConstruction(node);
      }
      if (ts.isTypeReferenceNode(node) && isOurClass(checker.getTypeAtLocation(node))) {
        if (node.typeName.getText(from) === plan.class) {
          isTypeUsed = true;
          return plan.deps;
        }
      }
      return undefined;
    };

    const renderConstruction = (node: ts.NewExpression) => {
      const args = (node.arguments ?? []).map(render);
      if (shape.construction.kind === 'factory') {
        used.add(shape.construction.name);
        return `${shape.construction.name}(${args.join(', ')})`;
      }
      if (shape.construction.kind === 'object') {
        return args[0] ?? '{}';
      }
      const { names } = shape.construction;
      return `{ ${args
        .map((arg, index) => (arg === names[index] ? arg : `${names[index]}: ${arg}`))
        .join(', ')} }`;
    };

    const renderMethod = ({ name, node }: Method) => {
      const isAsync = ts
        .getModifiers(node)
        ?.some((item) => item.kind === ts.SyntaxKind.AsyncKeyword);
      const types = node.typeParameters
        ? `<${node.typeParameters.map((item) => item.getText(from)).join(', ')}>`
        : '';
      const parameters = [
        ...(shape.needsDeps.has(name) ? [`${DEPS}: ${plan.deps}`] : []),
        ...node.parameters.map(render),
      ];
      const returns = node.type ? `: ${render(node.type)}` : '';
      const isPrivate = ts
        .getModifiers(node)
        ?.some((item) => item.kind === ts.SyntaxKind.PrivateKeyword);
      const star = ts.isMethodDeclaration(node) && node.asteriskToken ? '*' : '';
      const head = `${isPrivate ? '' : 'export '}${isAsync ? 'async ' : ''}function${star}`;
      return `${head} ${functionName(name)}${types}(${parameters.join(', ')})${returns} ${
        node.body ? render(node.body) : '{}'
      }`;
    };

    const renderClass = () => {
      const fields = fieldsOf(declaration as ts.ClassDeclaration, from, checker);
      const bag = fields.map((item) => `${item.name}${item.isOptional ? '?' : ''}: ${item.type};`);
      const type = `export type ${plan.deps} = {\n${bag.join('\n')}\n};`;
      const factory =
        shape.construction.kind === 'factory'
          ? [
              factoryText(
                declaration as ts.ClassDeclaration,
                from,
                plan.deps,
                shape.construction.name,
                render,
              ),
            ]
          : [];
      return [type, ...factory, ...[...methods.values()].map(renderMethod)].join('\n\n');
    };

    const edits = from.statements
      .map((statement) => ({
        start: statement.getStart(from),
        end: statement.end,
        text: statement === declaration ? renderClass() : render(statement),
      }))
      .filter((edit) => edit.text !== from.text.slice(edit.start, edit.end));
    return { edits, used, isTypeUsed };
  }

  function importFix(from: ts.SourceFile, used: ReadonlySet<string>, isTypeUsed: boolean) {
    const existing = from.statements.find(
      (statement): statement is ts.ImportDeclaration =>
        ts.isImportDeclaration(statement) &&
        (statement.importClause?.getText(from).match(/\w+/g)?.includes(plan.class) ?? false),
    );
    const names = [...used, ...(isTypeUsed ? [`type ${plan.deps}`] : [])];
    if (!existing) {
      const line = `import { ${names.join(', ')} } from '${relativeSpecifier(from.fileName, path)}';\n`;
      return names.length > 0 ? [{ start: 0, end: 0, text: line }] : [];
    }
    const bindings = existing.importClause?.namedBindings;
    const others =
      bindings && ts.isNamedImports(bindings)
        ? bindings.elements
            .filter((element) => (element.propertyName ?? element.name).text !== plan.class)
            .map((element) => {
              const isType =
                existing.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword &&
                !element.isTypeOnly;
              return `${isType ? 'type ' : ''}${element.getText(from)}`;
            })
        : [];
    const all = [...new Set([...others, ...names])];
    const text =
      all.length > 0
        ? `import { ${all.join(', ')} } from ${existing.moduleSpecifier.getText(from)};`
        : '';
    return [{ start: existing.getStart(from), end: existing.end, text }];
  }

  const mentioned = new RegExp(`\\b${plan.class}\\b|\\.(?:${[...methods.keys()].join('|')})\\b`);
  const candidates = project.sources().filter((from) => mentioned.test(from.text));
  const rewritten = candidates.flatMap((from) => {
    const { edits, used, isTypeUsed } = rewriteFile(from);
    if (from === file) {
      return [{ path: from.fileName, text: applyEdits(from.text, edits) }];
    }
    const mentions = from.statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) &&
        new RegExp(`\\b${plan.class}\\b`).test(statement.importClause?.getText(from) ?? ''),
    );
    if (edits.length === 0 && !mentions) {
      return [];
    }
    return [
      {
        path: from.fileName,
        text: applyEdits(from.text, [...edits, ...importFix(from, used, isTypeUsed)]),
      },
    ];
  });
  if (problems.length > 0) {
    throw new Error(`${plan.class} needs a decision first:\n${problems.join('\n')}`);
  }
  rewritten.forEach((item) => project.write(item.path, item.text));
}
