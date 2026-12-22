import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

export type Edit = { start: number; end: number; text: string };

export const FORMAT = ts.getDefaultFormatCodeSettings('\n');
export const PREFERENCES: ts.UserPreferences = {
  allowTextChangesInNewFiles: true,
  importModuleSpecifierEnding: 'js',
  importModuleSpecifierPreference: 'relative',
  preferTypeOnlyAutoImports: true,
  quotePreference: 'single',
};

export function applyEdits(text: string, edits: readonly Edit[]) {
  return [...edits]
    .sort((left, right) => right.start - left.start || right.end - left.end)
    .reduce((out, edit) => out.slice(0, edit.start) + edit.text + out.slice(edit.end), text);
}

function parseConfig(root: string) {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(root, 'tsconfig.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    },
  );
  if (!config) {
    throw new Error(`no tsconfig.json in ${root}`);
  }
  return config;
}

function flushText(path: string, text: string) {
  const isEmpty = text.replace(/export \{\s*\};?/g, '').trim() === '';
  if (isEmpty) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function openProject(packageDir: string) {
  const root = resolve(packageDir);
  const config = parseConfig(root);
  const files = new Set(config.fileNames);
  const overlay = new Map<string, string>();
  const versions = new Map<string, number>();
  const readText = (path: string) =>
    overlay.get(path) ?? (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

  const service = ts.createLanguageService({
    getScriptFileNames: () => [...files],
    getScriptVersion: (path) => String(versions.get(path) ?? 0),
    getScriptSnapshot: (path) => {
      const text = readText(path);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => config.options,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (path) => overlay.has(path) || ts.sys.fileExists(path),
    readFile: (path) => readText(path),
    readDirectory: ts.sys.readDirectory,
    directoryExists: (path) =>
      ts.sys.directoryExists(path) ||
      [...overlay.keys()].some((file) => file.startsWith(`${path}/`)),
    getDirectories: ts.sys.getDirectories,
    realpath: ts.sys.realpath,
  });

  function program() {
    const current = service.getProgram();
    if (!current) {
      throw new Error('the language service returned no program');
    }
    return current;
  }

  function write(path: string, text: string) {
    overlay.set(path, text);
    versions.set(path, (versions.get(path) ?? 0) + 1);
    files.add(path);
  }

  return {
    root,
    service,
    program,
    write,
    abs: (path: string) => resolve(root, path),
    rel: (path: string) => relative(root, path),
    read: (path: string) => readText(path) ?? '',
    source(path: string) {
      const file = program().getSourceFile(path);
      if (!file) {
        throw new Error(`${relative(root, path)} is not part of the program`);
      }
      return file;
    },
    sources: () =>
      program()
        .getSourceFiles()
        .filter((file) => files.has(file.fileName)),
    changed: () => [...overlay.keys()],
    focus(isKept: (path: string) => boolean) {
      for (const path of files) {
        if (!overlay.has(path) && !isKept(path)) {
          files.delete(path);
        }
      }
    },
    flush() {
      overlay.forEach((text, path) => flushText(path, text));
      return [...overlay.keys()].filter((path) => existsSync(path));
    },
  };
}

export type Project = ReturnType<typeof openProject>;

export function relativeSpecifier(from: string, to: string) {
  const path = relative(dirname(from), to).replace(/\.tsx?$/, '.js');
  return path.startsWith('.') ? path : `./${path}`;
}

export function statementNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
    );
  }
  const isNamed =
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isEnumDeclaration(statement);
  return isNamed && statement.name ? [statement.name.text] : [];
}

const DIRECTIVE_TAGS: ReadonlySet<string> = new Set(['deprecated', 'alias']);

export const directivesOf = (node: ts.Node) =>
  ts
    .getJSDocTags(node)
    .filter((tag) => DIRECTIVE_TAGS.has(tag.tagName.text))
    .map((tag) => {
      const text = ts.getTextOfJSDocComment(tag.comment)?.trim();
      return `/** @${[tag.tagName.text, text].filter(Boolean).join(' ')} */\n`;
    })
    .join('');
