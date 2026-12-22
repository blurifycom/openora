export const DOCS = {
  audit: 'docs/standards/audit.md',
  database: 'docs/standards/database.md',
  errors: 'docs/standards/errors.md',
  functions: 'docs/standards/functions.md',
  money: 'docs/standards/money.md',
  moduleStructure: 'docs/standards/module-structure.md',
  testing: 'docs/standards/testing.md',
  types: 'docs/standards/types.md',
  boundaryLint: 'docs/adr/0015-boundary-lint-custom-oxlint-plugin.md',
  singleCorePackage: 'docs/adr/0025-single-core-package-with-module-subpaths.md',
  moneyRepresentation: 'docs/adr/0029-money-representation-standard.md',
};

export function cite(message, doc) {
  if (!Object.values(DOCS).includes(doc)) {
    throw new Error(`cite() needs a path from DOCS, got ${doc}`);
  }
  return `${message} See ${doc}.`;
}
