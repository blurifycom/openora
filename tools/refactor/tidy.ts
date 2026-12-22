import ts from 'typescript';
import { type Edit, FORMAT, PREFERENCES, type Project, applyEdits } from './project.js';

function blankLineEdits(file: ts.SourceFile) {
  const isMultiline = (node: ts.Node) => node.getText(file).includes('\n');
  return file.statements.flatMap((statement, index): Edit[] => {
    const previous = file.statements[index - 1];
    if (!previous || ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
      return [];
    }
    const gap = file.text.slice(previous.end, statement.getStart(file));
    const wantsGap =
      ts.isImportDeclaration(previous) || isMultiline(previous) || isMultiline(statement);
    return wantsGap && gap === '\n' ? [{ start: previous.end, end: previous.end, text: '\n' }] : [];
  });
}

function namedElements(statement: ts.ImportDeclaration) {
  const bindings = statement.importClause?.namedBindings;
  return bindings && ts.isNamedImports(bindings) ? [...bindings.elements] : [];
}

function mergeImportEdits(file: ts.SourceFile) {
  const groups = new Map<string, ts.ImportDeclaration[]>();
  for (const statement of file.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      !statement.importClause?.name &&
      namedElements(statement).length > 0
    ) {
      const key = statement.moduleSpecifier.getText(file);
      groups.set(key, [...(groups.get(key) ?? []), statement]);
    }
  }
  const isTypeClause = (item: ts.ImportDeclaration) =>
    item.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
  return [...groups.entries()].flatMap(([specifier, statements]): Edit[] => {
    const [first, ...rest] = statements;
    if (!first || rest.length === 0) {
      return [];
    }
    const isAllTypes = statements.every(isTypeClause);
    const names = statements.flatMap((item) =>
      namedElements(item).map((element) =>
        isTypeClause(item) && !isAllTypes ? `type ${element.getText(file)}` : element.getText(file),
      ),
    );
    const text = `import ${isAllTypes ? 'type ' : ''}{ ${[...new Set(names)].join(', ')} } from ${specifier};`;
    return [
      { start: first.getStart(file), end: first.end, text },
      ...rest.map((item) => ({ start: item.getFullStart(), end: item.end, text: '' })),
    ];
  });
}

export function removeUnusedImports(project: Project, paths: readonly string[]) {
  const changes = paths
    .filter((path) => project.read(path).trim() !== '')
    .flatMap((path) =>
      project.service.organizeImports(
        { type: 'file', fileName: path, mode: ts.OrganizeImportsMode.RemoveUnused },
        FORMAT,
        PREFERENCES,
      ),
    );
  for (const { fileName, textChanges } of changes) {
    const edits = textChanges.map(({ span, newText }) => ({
      start: span.start,
      end: span.start + span.length,
      text: newText,
    }));
    project.write(fileName, applyEdits(project.read(fileName), edits));
  }
}

export function tidy(project: Project, paths: readonly string[]) {
  for (const path of paths) {
    for (const step of [mergeImportEdits, blankLineEdits]) {
      const text = project.read(path);
      const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
      const edits = step(file);
      if (edits.length > 0) {
        project.write(path, applyEdits(text, edits));
      }
    }
  }
}
