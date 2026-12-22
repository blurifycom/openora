import { HASH_VERSION } from '../../schema/index.js';
import { copyChain } from './copy-chain.js';
import { CopyError } from './copy.errors.js';
import type { CopyHooks } from './copy.types.js';
import { drainOutboxToLegacy } from './drain-outbox-to-legacy.js';
import { fenceChain } from './fence-chain.js';
import { parseFlags, USAGE, required } from './parse-flags.js';
import { retireLegacy } from './retire-legacy.js';
import { say } from './say.js';
import { sealHashEpochs } from './seal-hash-epochs.js';

export async function main(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  hooks: CopyHooks = {},
): Promise<number> {
  try {
    const { apply, fence, drain, retire, seal, legacyDates } = parseFlags(argv);
    if ([fence, drain, retire, seal].filter(Boolean).length > 1) {
      throw new CopyError(
        `--fence, --drain-outbox, --retire and --seal-hash-epochs are mutually exclusive\n${USAGE}`,
      );
    }
    const adminUrl = required(env, 'DATABASE_ADMIN_URL');
    const mode = apply ? 'applied' : 'dry run, nothing written';
    if (seal) {
      const report = await sealHashEpochs(
        { adminUrl, auditUrl: env['AUDIT_DATABASE_URL'], apply, legacyDates },
        hooks,
      );
      if (report) {
        say(
          report.applied
            ? `seal: hash version ${HASH_VERSION} from seq ${report.fromSeq} (${mode})`
            : `seal: hash version ${HASH_VERSION} would start at seq ${report.fromSeq}, ${report.legacy} (${mode})`,
        );
      }
      return 0;
    }
    const auditUrl = required(env, 'AUDIT_DATABASE_URL');
    if (drain) {
      const report = await drainOutboxToLegacy(
        { adminUrl, auditUrl, shipperUrl: env['AUDIT_SHIPPER_DATABASE_URL'], legacyDates },
        { apply },
        hooks,
      );
      say(`outbox rows queued: ${report.queued} (${mode})`);
      return 0;
    }
    const options = { adminUrl, auditUrl, apply, legacyDates };
    if (retire) {
      const retired = await retireLegacy(options, hooks);
      say(`retire: main audit_log rows ${apply ? 'retired' : 'to retire'}: ${retired} (${mode})`);
      return 0;
    }
    const report = fence ? await fenceChain(options, hooks) : await copyChain(options);
    say(
      `${fence ? 'fence: ' : ''}rows ${apply ? 'copied' : 'to copy'}: ${report.copied} (${mode})`,
    );
    return 0;
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : 'audit-copy failed'}\n`);
    return 1;
  }
}
