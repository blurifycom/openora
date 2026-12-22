import { basename } from 'node:path';
import { enclosingSymbol, reportUnlessBaselined } from './_baseline.mjs';
import { coreSrcSegments, filename, isTestFile, placeInLayer } from './_layout.mjs';
import { cite, DOCS } from './_messages.mjs';

export const isCoreSource = (file) => coreSrcSegments(file) !== null && !isTestFile(file);

function report(context, rule, symbol, node, message, doc) {
  reportUnlessBaselined(context, rule, symbol, { node, message: cite(message, doc) });
}

const camelCase = (kebab) => kebab.replace(/[-.](\w)/g, (_, letter) => letter.toUpperCase());

const pascalCase = (kebab) => camelCase(`-${kebab}`);

const constantCase = (kebab) => kebab.replace(/[-.]/g, '_').toUpperCase();

function exportedNames(program) {
  return program.body
    .filter((statement) => statement.type === 'ExportNamedDeclaration')
    .flatMap(({ declaration, specifiers }) =>
      declaration
        ? (declaration.declarations ?? [declaration]).map(({ id }) => id?.name)
        : specifiers.map(({ exported }) => exported.name ?? exported.value),
    );
}

const GROUP_FILE = /^(.+)\.(errors|mappers|types)\.ts$/;
const FREE_NAMES = new Set(['deps.ts', 'index.ts']);

export const fileMatchesExport = {
  create(context) {
    return {
      Program(node) {
        const place = placeInLayer(filename(context));
        if (
          place?.layer !== 'service' ||
          place.groups.length !== 1 ||
          place.isInTestFolder ||
          FREE_NAMES.has(place.base)
        ) {
          return;
        }
        const { base } = place;
        const [group] = place.groups;
        const kind = GROUP_FILE.exec(base);
        if (kind) {
          if (kind[1] !== group) {
            report(
              context,
              'file-matches-export',
              base,
              node,
              `${base} holds the ${kind[2]} of the group ${group}. Rename it to ${group}.${kind[2]}.ts.`,
              DOCS.moduleStructure,
            );
          }
          return;
        }
        const stem = base.replace(/\.ts$/, '');
        const wanted = [
          camelCase(stem),
          pascalCase(stem),
          constantCase(stem),
          `create${pascalCase(stem)}`,
        ];
        if (!exportedNames(node).some((name) => wanted.includes(name))) {
          report(
            context,
            'file-matches-export',
            base,
            node,
            `${base} exports none of ${wanted.join(', ')}. Name the file after its main ` +
              `export in kebab-case, or move the code to the file that carries its name.`,
            DOCS.moduleStructure,
          );
        }
      },
    };
  },
};

const ERROR_FACTORY = /^(?:createDomainError|(?:make|alreadyInUse)\w*Error)$/;
const ERROR_BASE = /(?:Error|Refused|Refusal)$/;

const isErrorFactoryCall = (node) =>
  node?.type === 'CallExpression' && ERROR_FACTORY.test(node.callee.name ?? '');

export const isErrorClass = ({ superClass }) =>
  isErrorFactoryCall(superClass) || ERROR_BASE.test(superClass?.name ?? '');

export const errorClassInErrorsFile = {
  create(context) {
    const file = filename(context);
    if (!isCoreSource(file) || file.endsWith('.errors.ts')) {
      return {};
    }
    const flag = (node, name) =>
      report(
        context,
        'error-class-in-errors-file',
        name,
        node,
        `${name} is an error class outside a *.errors.ts file. Move it to the *.errors.ts of its ` +
          'group (service/<group>/<group>.errors.ts) and import it from there.',
        DOCS.errors,
      );
    return {
      ClassDeclaration(node) {
        if (isErrorClass(node)) {
          flag(node, node.id?.name ?? 'anonymous');
        }
      },
      VariableDeclarator(node) {
        if (isErrorFactoryCall(node.init)) {
          flag(node, node.id.name);
        }
      },
    };
  },
};

export const oneClassPerFile = {
  create(context) {
    const file = filename(context);
    if (!isCoreSource(file) || file.endsWith('.errors.ts')) {
      return {};
    }
    let first = null;
    return {
      ClassDeclaration(node) {
        if (isErrorClass(node)) {
          return;
        }
        if (first === null) {
          first = node.id?.name;
          return;
        }
        const name = node.id?.name ?? 'anonymous';
        report(
          context,
          'one-class-per-file',
          name,
          node,
          `${basename(file)} already declares the class ${first}. Move ${name} to its own file, or ` +
            'make it a function that takes (deps, input) if it only holds dependencies.',
          DOCS.moduleStructure,
        );
      },
    };
  },
};

const DATABASE = /^(?:db|tx|trx|database|\w+Db)$/;
const QUERY_MEMBERS = new Set([
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'insert',
  'update',
  'delete',
  'execute',
  'transaction',
  'query',
]);

const isDatabase = (node) => DATABASE.test(node?.name ?? node?.property?.name ?? '');

const isWiringFile = (file) =>
  isCoreSource(file) && (basename(file) === 'plugin.ts' || placeInLayer(file)?.layer === 'wiring');

export const pluginIsWiring = {
  create(context) {
    const file = filename(context);
    if (!isWiringFile(file)) {
      return {};
    }
    const flag = (node, symbol, found) =>
      report(
        context,
        'plugin-is-wiring',
        symbol,
        node,
        `${found} puts a query in ${basename(file)}, which only wires dependencies. Move the query ` +
          'to a function in service/ and call it here.',
        DOCS.moduleStructure,
      );
    return {
      ImportDeclaration(node) {
        const isTypeOnly =
          node.importKind === 'type' ||
          (node.specifiers.length > 0 &&
            node.specifiers.every(({ importKind }) => importKind === 'type'));
        if (/^drizzle-orm(?:\/|$)/.test(node.source.value) && !isTypeOnly) {
          flag(node, `import:${node.source.value}`, `The import of ${node.source.value}`);
        }
      },
      MemberExpression(node) {
        const member = node.property?.name;
        if (QUERY_MEMBERS.has(member) && isDatabase(node.object)) {
          flag(node, `${enclosingSymbol(node)}:${member}`, `.${member}()`);
        }
      },
    };
  },
};
