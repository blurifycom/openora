import { cite, DOCS } from '../_messages.mjs';
import { filename, nestsTooDeep, placeInLayer } from '../_layout.mjs';

const SERVICE_FILE_ALLOWLIST = new Set([
  're-kyc-trigger.ts',
  'kyc-status-writer.ts',
  'rg-eval.ts',
  'phone-country.ts',
]);

export const layerFileNaming = {
  create(context) {
    return {
      Program(node) {
        const place = placeInLayer(filename(context));
        if (!place || place.layer === 'drizzle') {
          return;
        }
        const { layer, groups, isInTestFolder, base } = place;
        const needsTier =
          layer === '__tests__'
            ? groups.length === 0
            : isInTestFolder && /\.(?:test|spec)\.ts$/.test(base);

        if (nestsTooDeep(place)) {
          context.report({
            node,
            message: cite(
              `${layer}/${groups.join('/')}/ nests a second level inside ${layer}/. Keep one group ` +
                `level: move ${base} to ${layer}/${groups[0]}/ or give it its own group.`,
              DOCS.moduleStructure,
            ),
          });
        }
        if (
          layer === 'service' &&
          groups.length === 0 &&
          !isInTestFolder &&
          !/\.(?:service|errors)\.ts$/.test(base) &&
          !SERVICE_FILE_ALLOWLIST.has(base)
        ) {
          context.report({
            node,
            message: cite(
              `${base} is in service/ but doesn't end .service.ts or .errors.ts - rename it (eg wallet.service.ts) ` +
                'or move it into a group folder, service/<group>/.',
              DOCS.moduleStructure,
            ),
          });
        }
        if (needsTier && !TEST_TIER_SUFFIXES.some((suffix) => base.endsWith(suffix))) {
          context.report({
            node,
            message: cite(
              `${base} is in __tests__/ but doesn't end ${TEST_TIER_SUFFIXES.join(', ')} - rename it to the tier it runs in.`,
              DOCS.testing,
            ),
          });
        }
      },
    };
  },
};

const REAL_INFRA_FACTORIES = new Set(['createTestDb', 'createTestRedis']);

const TEST_TIER_SUFFIXES = ['.unit.test.ts', '.int.test.ts', '.e2e.test.ts'];

export const intTestFileNaming = {
  create(context) {
    const file = filename(context);
    if (!file.endsWith('.unit.test.ts')) {
      return {};
    }
    return {
      ImportDeclaration(node) {
        const usesRealInfra = node.specifiers.some(
          (s) => s.imported && REAL_INFRA_FACTORIES.has(s.imported.name),
        );
        if (!usesRealInfra) {
          return;
        }
        context.report({
          node,
          message: cite(
            `${file.split('/').pop()} imports ${[...REAL_INFRA_FACTORIES].join('/')} but is not ` +
              'named *.int.test.ts - rename it so it runs in test:integration, not test:unit.',
            DOCS.testing,
          ),
        });
      },
    };
  },
};
