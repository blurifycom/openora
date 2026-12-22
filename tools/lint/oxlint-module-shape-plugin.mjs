import { adminGuardFirst } from './_admin-guard-rule.mjs';
import {
  errorClassInErrorsFile,
  fileMatchesExport,
  oneClassPerFile,
  pluginIsWiring,
} from './_split-rules.mjs';
import { moduleFilePlacement } from './module-shape/module-file-placement.mjs';
import { layerFileNaming, intTestFileNaming } from './module-shape/file-naming-rules.mjs';
import {
  noInlinePgEnum,
  noNaiveTimestamp,
  noFloatMoney,
  drizzleSnakeCase,
} from './module-shape/drizzle-schema-rules.mjs';
import { noRelativeZoneEscape } from './module-shape/no-relative-zone-escape.mjs';
import {
  noReinferImportedSchema,
  noRawZUuid,
  noInlineZEnumOutsideContract,
} from './module-shape/contract-schema-rules.mjs';
import {
  noBareStringIdParam,
  noUnboundedDbFanout,
} from './module-shape/service-and-router-rules.mjs';
import { noBareEmitOfStateEvent } from './module-shape/no-bare-emit-of-state-event.mjs';
import { noErrorSubclass } from './module-shape/no-error-subclass.mjs';
import { noAdapterCallInTx } from './module-shape/no-adapter-call-in-tx.mjs';
import { noSleepInTests } from './module-shape/no-sleep-in-tests.mjs';

export { readInformationalTopics } from './module-shape/no-bare-emit-of-state-event.mjs';

export default {
  meta: { name: 'oss-module-shape' },
  rules: {
    'module-file-placement': moduleFilePlacement,
    'layer-file-naming': layerFileNaming,
    'int-test-file-naming': intTestFileNaming,
    'no-inline-pg-enum': noInlinePgEnum,
    'no-relative-zone-escape': noRelativeZoneEscape,
    'no-reinfer-imported-schema': noReinferImportedSchema,
    'no-bare-string-id-param': noBareStringIdParam,
    'no-unbounded-db-fanout': noUnboundedDbFanout,
    'no-naive-timestamp': noNaiveTimestamp,
    'no-float-money': noFloatMoney,
    'drizzle-snake-case': drizzleSnakeCase,
    'no-raw-z-uuid': noRawZUuid,
    'no-inline-z-enum-outside-contract': noInlineZEnumOutsideContract,
    'admin-guard-first': adminGuardFirst,
    'no-bare-emit-of-state-event': noBareEmitOfStateEvent,
    'no-error-subclass': noErrorSubclass,
    'no-adapter-call-in-tx': noAdapterCallInTx,
    'no-sleep-in-tests': noSleepInTests,
    'file-matches-export': fileMatchesExport,
    'error-class-in-errors-file': errorClassInErrorsFile,
    'one-class-per-file': oneClassPerFile,
    'plugin-is-wiring': pluginIsWiring,
  },
};
