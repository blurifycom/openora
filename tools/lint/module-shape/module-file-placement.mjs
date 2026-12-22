import { cite, DOCS } from '../_messages.mjs';
import {
  coreSrcSegments,
  ENGINE_ZONES,
  EXCLUDED_TOP_DIRS,
  filename,
  LAYER_DIRS,
} from '../_layout.mjs';

const ROOT_ALLOWED_FILES = new Set([
  'index.ts',
  'plugin.ts',
  'migrate.ts',
  'drizzle.config.ts',
  'contracts.ts',
  'server.ts',
  'react.ts',
  'admin-reporting.ts',
  'admin-user-directory.ts',
  'sealed.ts',
  'assert.ts',
]);

export const moduleFilePlacement = {
  create(context) {
    return {
      Program(node) {
        const segments = coreSrcSegments(filename(context));
        if (!segments || segments.length < 2) {
          return;
        }
        const [domain, ...rest] = segments;
        if (ENGINE_ZONES.has(domain) || EXCLUDED_TOP_DIRS.has(domain)) {
          return;
        }

        if (rest.length === 1) {
          if (!ROOT_ALLOWED_FILES.has(rest[0])) {
            context.report({
              node,
              message: cite(
                `${rest[0]} sits at the packages/core/src/${domain} root but isn't a ` +
                  'sanctioned root file (index.ts, plugin.ts, migrate.ts, drizzle.config.ts, ' +
                  'contracts.ts, server.ts, react.ts, or a surveyed feature file). Move it into ' +
                  'a canonical layer dir (schema/, contract/, service/, router/, wiring/, ' +
                  'adapters/, react/, drizzle/, __tests__/, seed/).',
                DOCS.moduleStructure,
              ),
            });
          }
          return;
        }

        if (LAYER_DIRS.has(rest[0])) {
          return;
        }

        if (rest.length === 2) {
          if (!ROOT_ALLOWED_FILES.has(rest[1])) {
            context.report({
              node,
              message: cite(
                `${rest[1]} sits at the packages/core/src/${domain}/${rest[0]} module root but ` +
                  "isn't a sanctioned root file. Move it into a canonical layer dir (schema/, " +
                  'contract/, service/, router/, wiring/, adapters/, react/, drizzle/, __tests__/).',
                DOCS.moduleStructure,
              ),
            });
          }
          return;
        }

        if (LAYER_DIRS.has(rest[1])) {
          return;
        }

        context.report({
          node,
          message: cite(
            `packages/core/src/${domain}/${rest[0]}/${rest[1]} is not a canonical layer dir ` +
              '(schema, contract, service, router, wiring, adapters, react, drizzle, __tests__, ' +
              'seed) and not a sanctioned root file. Place new files inside a canonical layer.',
            DOCS.moduleStructure,
          ),
        });
      },
    };
  },
};
