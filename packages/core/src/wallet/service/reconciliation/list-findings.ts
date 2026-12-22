import { eq, and, desc, count } from 'drizzle-orm';
import { playerIdsOfUsers } from '@openora/core/contracts';
import { serializeRow, pageToOffset } from '@openora/core/server';
import type {
  WalletReconciliationFinding as WalletReconciliationFindingDto,
  ListReconciliationFindingsInput,
  WalletReconciliationFindingListItem,
} from '../../contract/index.js';
import {
  type WalletReconciliationFinding as WalletReconciliationFindingRow,
  walletReconciliationFinding,
  wallet,
  walletTransaction,
} from '../../schema/index.js';
import { depositAddressOwners } from '../deposit-address/deposit-address-owner.js';
import type { ReconciliationDeps } from './deps.js';

export function toFindingDto(row: WalletReconciliationFindingRow): WalletReconciliationFindingDto {
  return serializeRow(row, { dateFields: ['createdAt', 'resolvedAt'], decimalFields: [] });
}

export async function listFindings(
  deps: ReconciliationDeps,
  filter: ListReconciliationFindingsInput,
) {
  const db = deps.drizzle.db;
  const conditions = [];
  if (filter.status) {
    conditions.push(eq(walletReconciliationFinding.status, filter.status));
  }
  if (filter.kind) {
    conditions.push(eq(walletReconciliationFinding.kind, filter.kind));
  }
  if (filter.providerName) {
    conditions.push(eq(walletReconciliationFinding.providerName, filter.providerName));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, [{ n } = { n: 0 }]] = await Promise.all([
    db
      .select({ finding: walletReconciliationFinding, transactionOwner: wallet.userId })
      .from(walletReconciliationFinding)
      .leftJoin(
        walletTransaction,
        eq(walletTransaction.id, walletReconciliationFinding.transactionId),
      )
      .leftJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(where)
      .orderBy(desc(walletReconciliationFinding.createdAt), desc(walletReconciliationFinding.id))
      .limit(filter.limit)
      .offset(pageToOffset(filter.page, filter.limit)),
    db.select({ n: count() }).from(walletReconciliationFinding).where(where),
  ]);

  const byAddress = rows.flatMap(({ finding, transactionOwner }) =>
    transactionOwner === null && finding.address !== null
      ? [{ id: finding.id, address: finding.address, tag: finding.tag, network: finding.network }]
      : [],
  );
  const addressOwners = await depositAddressOwners(
    deps.wallet,
    byAddress.map(({ address, tag, network }) => ({
      address,
      tag: tag ?? undefined,
      network: network ?? undefined,
    })),
  );
  const addressOwnerOf = new Map(byAddress.map(({ id }, i) => [id, addressOwners[i] ?? null]));
  const owners = rows.map(
    ({ finding, transactionOwner }) => transactionOwner ?? addressOwnerOf.get(finding.id) ?? null,
  );
  const playerIds = await playerIdsOfUsers(
    deps.identityReader,
    owners.filter((owner) => owner !== null),
  );
  const items: WalletReconciliationFindingListItem[] = rows.map(({ finding }, i) => {
    const owner = owners[i];
    return {
      ...toFindingDto(finding),
      playerId: owner ? (playerIds.get(owner) ?? null) : null,
    };
  });

  return {
    items,
    total: Number(n),
    page: filter.page,
    limit: filter.limit,
  };
}
