import { basename, dirname, resolve } from 'node:path';
import ts from 'typescript';
import {
  type Edit,
  type Project,
  applyEdits,
  directivesOf,
  relativeSpecifier,
  statementNames,
} from './project.js';

export type Moves = Record<string, readonly string[]>;

type Group = { path: string; statements: ts.Statement[] };
type Binding = { specifier: string; clause: string; isType: boolean };

const ANY_MEANING =
  ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias;

const isTypeStatement = (statement: ts.Statement) =>
  ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement);

const isExported = (statement: ts.Statement) =>
  ts.canHaveModifiers(statement) &&
  (ts.getModifiers(statement) ?? []).some((item) => item.kind === ts.SyntaxKind.ExportKeyword);

function isPropertyName(node: ts.Identifier) {
  const { parent } = node;
  if (ts.isQualifiedName(parent)) {
    return parent.right === node;
  }
  if (ts.isBindingElement(parent)) {
    return parent.propertyName === node;
  }
  const isMember =
    ts.isPropertyAccessExpression(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isMethodSignature(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isNamedTupleMember(parent) ||
    ts.isEnumMember(parent);
  return isMember && parent.name === node;
}

function importBindings(file: ts.SourceFile) {
  const bindings = new Map<string, Binding>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) {
      continue;
    }
    const { importClause } = statement;
    const specifier = (statement.moduleSpecifier as ts.StringLiteral).text;
    const isTypeClause = importClause.phaseModifier === ts.SyntaxKind.TypeKeyword;
    if (importClause.name) {
      const clause = importClause.name.text;
      bindings.set(clause, { specifier, clause, isType: isTypeClause });
    }
    const named = importClause.namedBindings;
    if (named && ts.isNamespaceImport(named)) {
      bindings.set(named.name.text, {
        specifier,
        clause: `* as ${named.name.text}`,
        isType: isTypeClause,
      });
    }
    if (named && ts.isNamedImports(named)) {
      for (const element of named.elements) {
        const original = element.propertyName ? `${element.propertyName.text} as ` : '';
        bindings.set(element.name.text, {
          specifier,
          clause: `{${original}${element.name.text}}`,
          isType: isTypeClause || element.isTypeOnly,
        });
      }
    }
  }
  return bindings;
}

const RANK = [
  (specifier: string) => !specifier.startsWith('.') && !specifier.startsWith('@openora/'),
  (specifier: string) => specifier.startsWith('@openora/'),
  (specifier: string) => specifier.startsWith('../'),
  () => true,
];

function bySpecifier(left: Binding, right: Binding) {
  const rank = ({ specifier }: Binding) => RANK.findIndex((matches) => matches(specifier));
  const depth = ({ specifier }: Binding) => specifier.split('../').length;
  return (
    rank(left) - rank(right) ||
    depth(right) - depth(left) ||
    left.specifier.localeCompare(right.specifier)
  );
}

function importLines(unsorted: readonly Binding[]) {
  const bindings = [...unsorted].sort(bySpecifier);
  const named = new Map<string, Map<string, boolean>>();
  const lines: string[] = [];
  for (const { specifier, clause, isType } of bindings) {
    if (!clause.startsWith('{')) {
      lines.push(`import ${isType ? 'type ' : ''}${clause} from '${specifier}';`);
      continue;
    }
    const names = named.get(specifier) ?? new Map<string, boolean>();
    const name = clause.slice(1, -1);
    names.set(name, (names.get(name) ?? true) && isType);
    named.set(specifier, names);
  }
  for (const [specifier, names] of named) {
    const isAllTypes = [...names.values()].every(Boolean);
    const list = [...names].map(([name, isType]) =>
      isType && !isAllTypes ? `type ${name}` : name,
    );
    lines.push(`import ${isAllTypes ? 'type ' : ''}{ ${list.join(', ')} } from '${specifier}';`);
  }
  return lines;
}

function groupStatements(project: Project, source: string, moves: Moves) {
  const file = project.source(source);
  const targetOf = new Map(
    Object.entries(moves).flatMap(([target, names]) =>
      names.map((name) => [name, project.abs(target)] as const),
    ),
  );
  const groups = new Map<string, Group>();
  const pathOfName = new Map<string, string>();
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      continue;
    }
    const names = statementNames(statement);
    const paths = new Set(names.map((name) => targetOf.get(name) ?? source));
    if (paths.size > 1) {
      throw new Error(`${names.join(', ')} share one statement but name different targets`);
    }
    const path = [...paths][0] ?? source;
    names.forEach((name) => pathOfName.set(name, path));
    const group = groups.get(path) ?? { path, statements: [] };
    group.statements.push(statement);
    groups.set(path, group);
  }
  const missing = [...targetOf.keys()].filter((name) => !pathOfName.has(name));
  if (missing.length > 0) {
    throw new Error(`${project.rel(source)} does not declare: ${missing.join(', ')}`);
  }
  return { file, groups: [...groups.values()], pathOfName };
}

function resolvesTo(from: string, specifier: string, project: Project) {
  if (specifier.startsWith('.')) {
    return resolve(dirname(from), specifier).replace(/\.js$/, '.ts');
  }
  const mapped = project.program().getCompilerOptions().paths?.[specifier]?.[0];
  return mapped ? project.abs(mapped) : undefined;
}

function rewriteImporters(
  project: Project,
  source: string,
  pathOfName: ReadonlyMap<string, string>,
  isKept: (path: string) => boolean,
) {
  const stem = basename(source, '.ts');
  for (const file of project.sources()) {
    if (file.fileName === source || isKept(file.fileName) || !file.text.includes(stem)) {
      continue;
    }
    const edits = file.statements.flatMap((statement): Edit[] => {
      const isLink = ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement);
      if (!isLink || !statement.moduleSpecifier) {
        return [];
      }
      const specifier = (statement.moduleSpecifier as ts.StringLiteral).text;
      if (resolvesTo(file.fileName, specifier, project) !== source) {
        return [];
      }
      const list = ts.isImportDeclaration(statement)
        ? statement.importClause?.namedBindings
        : statement.exportClause;
      if (!list || !(ts.isNamedImports(list) || ts.isNamedExports(list))) {
        throw new Error(`${project.rel(file.fileName)} imports the whole ${project.rel(source)}`);
      }
      const isTypeOnly = ts.isImportDeclaration(statement)
        ? statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
        : statement.isTypeOnly;
      const keyword = `${ts.isImportDeclaration(statement) ? 'import' : 'export'}${isTypeOnly ? ' type' : ''}`;
      const byPath = new Map<string, string[]>();
      for (const element of list.elements) {
        const name = (element.propertyName ?? element.name).text;
        const path = pathOfName.get(name) ?? source;
        byPath.set(path, [...(byPath.get(path) ?? []), element.getText(file)]);
      }
      const text = [...byPath]
        .map(([path, names]) => {
          const from = path === source ? specifier : relativeSpecifier(file.fileName, path);
          return `${keyword} { ${names.join(', ')} } from '${from}';`;
        })
        .join('\n');
      return [{ start: statement.getStart(file), end: statement.end, text }];
    });
    if (edits.length > 0) {
      project.write(file.fileName, applyEdits(file.text, edits));
    }
  }
}

function barrelLine(source: string, group: Group, leaked: ReadonlySet<string>) {
  const specifier = relativeSpecifier(source, group.path);
  const visible = group.statements.filter(isExported);
  if (visible.length === 0) {
    return [];
  }
  const hasLeak = group.statements.some((item) =>
    statementNames(item).some((name) => leaked.has(name)),
  );
  if (!hasLeak) {
    return [`export * from '${specifier}';`];
  }
  const names = visible.flatMap((item) =>
    statementNames(item).map((name) => (isTypeStatement(item) ? `type ${name}` : name)),
  );
  return [`export { ${names.join(', ')} } from '${specifier}';`];
}

function appendBarrel(
  project: Project,
  source: string,
  groups: readonly Group[],
  leaked: ReadonlySet<string>,
) {
  const lines = groups
    .filter((group) => group.path !== source)
    .flatMap((group) => barrelLine(source, group, leaked));
  project.write(source, `${project.read(source).trimEnd()}\n${lines.join('\n')}\n`);
}

type Needs = {
  bindings: readonly Binding[];
  globals: ReadonlySet<string>;
  shared: ReadonlySet<string>;
};

const localName = ({ clause }: Binding) => /(\w+)\}?$/.exec(clause)?.[1] ?? clause;

function assertNoClash(project: Project, group: Group, { bindings, globals }: Needs) {
  const text = project.read(group.path);
  const target = ts.createSourceFile(group.path, text, ts.ScriptTarget.Latest, true);
  const imports = importBindings(target);
  const declared = new Set(target.statements.flatMap(statementNames));
  const isOther = (need: Binding) => {
    const present = imports.get(localName(need));
    const isEqual = present?.specifier === need.specifier && present.clause === need.clause;
    return declared.has(localName(need)) || (present !== undefined && !isEqual);
  };
  const clashes = [
    ...group.statements
      .flatMap(statementNames)
      .filter((name) => declared.has(name) || imports.has(name)),
    ...bindings.filter(isOther).map(localName),
    ...[...globals].filter((name) => declared.has(name) || imports.has(name)),
  ];
  if (clashes.length > 0) {
    throw new Error(
      `${project.rel(group.path)} already binds ${[...new Set(clashes)].join(', ')} to something else`,
    );
  }
}

function isDeclaredAtFileLevel(symbol: ts.Symbol, file: ts.SourceFile) {
  return symbol.declarations?.some(
    (item) =>
      item.getSourceFile() === file &&
      ts.findAncestor(item.parent, (parent) => ts.isBlock(parent) || ts.isFunctionLike(parent)) ===
        undefined,
  );
}

function needsFinder(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  pathOfName: ReadonlyMap<string, string>,
) {
  const imports = importBindings(file);
  const typeNames = new Set(file.statements.filter(isTypeStatement).flatMap(statementNames));
  const valueNames = new Set(
    file.statements.filter((item) => !isTypeStatement(item)).flatMap(statementNames),
  );

  return (group: Group): Needs => {
    const bindings = new Map<string, Binding>();
    const globals = new Set<string>();
    const shared = new Set<string>();
    const bind = (name: string) => {
      const imported = imports.get(name);
      const home = pathOfName.get(name);
      if (imported) {
        const specifier = imported.specifier.startsWith('.')
          ? relativeSpecifier(group.path, resolve(dirname(file.fileName), imported.specifier))
          : imported.specifier;
        bindings.set(name, { ...imported, specifier });
      } else if (home && home !== group.path) {
        shared.add(name);
        bindings.set(name, {
          specifier: relativeSpecifier(group.path, home),
          clause: `{${name}}`,
          isType: typeNames.has(name) && !valueNames.has(name),
        });
      }
    };
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) && !isPropertyName(node)) {
        const found = checker.resolveName(node.text, node, ANY_MEANING, true);
        if (!found) {
          globals.add(node.text);
        } else if (isDeclaredAtFileLevel(found, file)) {
          bind(node.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    group.statements.forEach(visit);
    return { bindings: [...bindings.values()], globals, shared };
  };
}

export function moveSymbols(project: Project, sourcePath: string, moves: Moves) {
  const source = project.abs(sourcePath);
  const isBarrel = basename(source) === 'index.ts';
  const { file, groups, pathOfName } = groupStatements(project, source, moves);
  const needsOf = needsFinder(project.program().getTypeChecker(), file, pathOfName);
  const needs = new Map(groups.map((group) => [group.path, needsOf(group)]));
  for (const group of groups) {
    const groupNeeds = needs.get(group.path);
    if (groupNeeds && group.path !== source) {
      assertNoClash(project, group, groupNeeds);
    }
  }
  const shared = new Set([...needs.values()].flatMap((item) => [...item.shared]));
  const leaked = new Set(
    file.statements
      .filter((item) => !isExported(item))
      .flatMap(statementNames)
      .filter((name) => shared.has(name)),
  );
  const isInsideBarrel = (path: string) => isBarrel && dirname(path) !== dirname(source);
  rewriteImporters(project, source, pathOfName, isInsideBarrel);

  const sideEffects = file.statements
    .filter((item) => ts.isImportDeclaration(item) && !item.importClause)
    .map((item) => item.getText(file));
  for (const group of groups) {
    const blocks = group.statements.map((item) => {
      const isLeaked = statementNames(item).some((name) => leaked.has(name));
      return `${directivesOf(item)}${isLeaked ? 'export ' : ''}${item.getText(file)}`;
    });
    const isSource = group.path === source;
    const existing = isSource ? '' : project.read(group.path);
    const lines = [
      ...(isSource ? sideEffects : []),
      ...importLines(needs.get(group.path)?.bindings ?? []),
    ];
    project.write(
      group.path,
      [lines.join('\n'), existing.trim(), blocks.join('\n\n')].filter(Boolean).join('\n\n') + '\n',
    );
  }
  if (!groups.some((group) => group.path === source)) {
    project.write(source, '');
  }
  if (isBarrel) {
    appendBarrel(project, source, groups, leaked);
  }
}
