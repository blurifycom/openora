import { cite, DOCS } from '../_messages.mjs';
import { coreSrcSegments, filename } from '../_layout.mjs';

function isContractOrSchemaZone(file) {
  return /\/(contract|contracts|schemas)\//.test(file);
}

function isContractSchemaSpecifier(spec) {
  return /(^|\/)(contract|contracts|schemas)(\/|$)/.test(spec);
}

function isZInferTypeName(typeName) {
  return (
    typeName?.type === 'TSQualifiedName' &&
    typeName.left?.type === 'Identifier' &&
    typeName.left.name === 'z' &&
    typeName.right?.type === 'Identifier' &&
    typeName.right.name === 'infer'
  );
}

export const noReinferImportedSchema = {
  create(context) {
    if (isContractOrSchemaZone(filename(context))) {
      return {};
    }
    const importedFrom = new Map();
    return {
      ImportDeclaration(node) {
        const source = node.source?.value;
        if (typeof source !== 'string' || !isContractSchemaSpecifier(source)) {
          return;
        }
        for (const spec of node.specifiers ?? []) {
          if (spec.type === 'ImportSpecifier' || spec.type === 'ImportDefaultSpecifier') {
            importedFrom.set(spec.local.name, source);
          }
        }
      },
      TSTypeReference(node) {
        if (!isZInferTypeName(node.typeName)) {
          return;
        }
        const arg = node.typeArguments?.params?.[0];
        if (arg?.type !== 'TSTypeQuery' || arg.exprName?.type !== 'Identifier') {
          return;
        }
        const schemaName = arg.exprName.name;
        const source = importedFrom.get(schemaName);
        if (!source) {
          return;
        }
        context.report({
          node,
          message: cite(
            `z.infer<typeof ${schemaName}> re-infers a type already exported from '${source}'. ` +
              'Import the type from the owning contract instead of re-inferring it here ' +
              `(eg import type { ${schemaName.replace(/Schema$/, '')} } from '${source}').`,
            DOCS.types,
          ),
        });
      },
    };
  },
};

function rootIdentifierName(node) {
  let current = node;
  while (current) {
    if (current.type === 'Identifier') {
      return current.name;
    }
    if (current.type === 'CallExpression') {
      current = current.callee;
    } else if (current.type === 'MemberExpression') {
      current = current.object;
    } else {
      return null;
    }
  }
  return null;
}

export const noRawZUuid = {
  create(context) {
    const file = filename(context);
    if (!coreSrcSegments(file) || /\/contracts\/schemas\/common(?:\/[^/]+)?\.ts$/.test(file)) {
      return {};
    }
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee?.type !== 'MemberExpression' ||
          callee.property?.type !== 'Identifier' ||
          callee.property.name !== 'uuid' ||
          rootIdentifierName(callee.object) !== 'z'
        ) {
          return;
        }
        context.report({
          node,
          message: cite(
            'Use UuidSchema (@openora/core/contracts) instead of z.uuid()/z.string().uuid() - ' +
              'a single source of truth for the uuid shape across contracts.',
            DOCS.types,
          ),
        });
      },
    };
  },
};

export const noInlineZEnumOutsideContract = {
  create(context) {
    const file = filename(context);
    if (!coreSrcSegments(file) || isContractOrSchemaZone(file)) {
      return {};
    }
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee?.type !== 'MemberExpression' ||
          callee.object?.type !== 'Identifier' ||
          callee.object.name !== 'z' ||
          callee.property?.type !== 'Identifier' ||
          callee.property.name !== 'enum' ||
          node.arguments?.[0]?.type !== 'ArrayExpression'
        ) {
          return;
        }
        context.report({
          node,
          message: cite(
            'Inline z.enum([...]) duplicates a value set. Define the enum triple (values tuple + ' +
              'z.enum(tuple) + inferred type) on the contract surface and import it - single source ' +
              'of truth for enums.',
            DOCS.types,
          ),
        });
      },
    };
  },
};
