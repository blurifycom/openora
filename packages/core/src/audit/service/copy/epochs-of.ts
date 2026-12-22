import { Client } from 'pg';
import { HASH_EPOCH_PRESENT_SQL } from '../../schema/index.js';
import { CopyError } from './copy.errors.js';
import type { Epoch } from './copy.types.js';

const EPOCHS_SQL = `SELECT version, from_seq::text AS "fromSeq" FROM audit_hash_epoch ORDER BY from_seq`;

export async function epochsOf(db: Client): Promise<Epoch[]> {
  const { rows } = await db.query<{ present: boolean }>(HASH_EPOCH_PRESENT_SQL);
  if (!rows[0]?.present) {
    return [];
  }
  return (await db.query<Epoch>(EPOCHS_SQL)).rows;
}

export const epochText = (epochs: readonly { version: number; fromSeq: number | string }[]) =>
  epochs.map(({ version, fromSeq }) => `v${version} from seq ${fromSeq}`).join(', ');

export async function epochGap(
  source: Client,
  target: Client,
): Promise<{ missing: Epoch[]; extra: Epoch[] }> {
  const [from, to] = [await epochsOf(source), await epochsOf(target)];
  const diverged = from.some((epoch, index) => {
    const copy = to[index];
    return copy !== undefined && (copy.version !== epoch.version || copy.fromSeq !== epoch.fromSeq);
  });
  if (diverged) {
    throw new CopyError(
      `audit_hash_epoch differs in the source (${epochText(from)}) and the target (${epochText(to)})`,
    );
  }
  return { missing: from.slice(to.length), extra: to.slice(from.length) };
}
