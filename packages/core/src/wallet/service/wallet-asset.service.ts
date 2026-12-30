import { and, asc, count, eq, inArray, or, sql } from 'drizzle-orm';
import {
  createLogger,
  DrizzleService,
  findOneOrThrow,
  makeConflictError,
  makeNotFoundError,
  serializeRow,
  withAdvisoryXactLocks,
  type DrizzleTx,
} from '@openora/core/server';
import {
  PaymentAssetDescriptionSchema,
  type AuditWritePort,
  type ClientMeta,
  type PaymentAdapter,
  type PaymentAssetDescription,
  type PaymentProviderRegistry,
  type User,
  type WalletTransactionStatus,
  type WalletTransactionType,
} from '@openora/core/contracts';
import {
  walletAsset,
  walletBalance,
  walletDepositAddress,
  walletTransaction,
  type WalletAssetRow,
} from '../schema/index.js';
import type {
  CreateWalletAssetInput,
  PublicWalletAsset,
  UpdateWalletAssetInput,
  WalletAsset,
} from '../contract/index.js';

const logger = createLogger('wallet');

export const WalletAssetNotFoundError = makeNotFoundError('WalletAsset');

export const WalletAssetAlreadyExistsError = makeConflictError(
  'WalletAssetAlreadyExistsError',
  'An asset is already configured for this currency and network',
);

export const WalletAssetUnsupportedError = makeConflictError(
  'WalletAssetUnsupportedError',
  'The bound payment adapter cannot serve this currency and network',
);

export const WalletAssetProviderUnavailableError = makeConflictError(
  'WalletAssetProviderUnavailableError',
  'The payment provider could not describe this asset. Try again later',
  { code: 'WALLET_ASSET_PROVIDER_UNAVAILABLE' },
);

export const WalletAssetMismatchError = makeConflictError(
  'WalletAssetMismatchError',
  'providerAssetId belongs to a different currency or network',
  { code: 'WALLET_ASSET_MISMATCH' },
);

export const WalletAssetChangedError = makeConflictError(
  'WalletAssetChangedError',
  'The asset changed while it was being updated. Reload it and try again',
  { code: 'WALLET_ASSET_CHANGED' },
);

export const WalletAssetInUseError = makeConflictError(
  'WalletAssetInUseError',
  'Players still hold a balance in this currency',
  { code: 'WALLET_ASSET_BALANCE_HELD' },
);

export const WalletAssetHasIssuedAddressesError = makeConflictError(
  'WalletAssetHasIssuedAddressesError',
  'A deposit address was already issued for this currency and network',
  { code: 'WALLET_ASSET_ADDRESS_ISSUED' },
);

export const WalletAssetUnknownProviderError = makeConflictError(
  'WalletAssetUnknownProviderError',
  'providerName is not a registered payment provider',
);

export const WalletAssetHasInFlightTransactionsError = makeConflictError(
  'WalletAssetHasInFlightTransactionsError',
  'A pending, on-hold or processing transaction exists for this currency and network',
  { code: 'WALLET_ASSET_TRANSACTION_IN_FLIGHT' },
);

export const IN_FLIGHT_TRANSACTION_STATUSES = [
  'pending',
  'on_hold',
  'processing',
] as const satisfies readonly WalletTransactionStatus[];

const PUBLIC_ASSET_COLUMNS = {
  currency: walletAsset.currency,
  network: walletAsset.network,
  minDeposit: walletAsset.minDeposit,
  minWithdrawal: walletAsset.minWithdrawal,
  withdrawalFee: walletAsset.withdrawalFee,
  depositEnabled: walletAsset.depositEnabled,
  withdrawalEnabled: walletAsset.withdrawalEnabled,
  decimals: walletAsset.decimals,
  networkLabel: walletAsset.networkLabel,
  addressFormat: walletAsset.addressFormat,
};

type WalletAssetMetadata = Pick<
  WalletAssetRow,
  | 'decimals'
  | 'networkLabel'
  | 'addressFormat'
  | 'nativeCurrency'
  | 'nativeProviderAssetId'
  | 'contractAddress'
>;

const UNDESCRIBED_ASSET: WalletAssetMetadata = {
  decimals: null,
  networkLabel: null,
  addressFormat: null,
  nativeCurrency: null,
  nativeProviderAssetId: null,
  contractAddress: null,
};

function toWalletAssetDto(row: WalletAssetRow): WalletAsset {
  return serializeRow(row, { dateFields: ['createdAt', 'updatedAt'], decimalFields: [] });
}

export function withAssetCatalogLock<T>(
  txn: DrizzleTx,
  currency: string,
  mode: 'exclusive' | 'shared',
  fn: () => Promise<T>,
): Promise<T> {
  return withAdvisoryXactLocks(txn, [`wallet-assets:${currency.toUpperCase()}`], fn, mode);
}

export type WalletAssetServiceDeps = {
  drizzle: DrizzleService;
  payment: PaymentAdapter;
  paymentProviders: PaymentProviderRegistry;
  audit: AuditWritePort;
};

export class WalletAssetService {
  private readonly drizzle: DrizzleService;
  private readonly payment: PaymentAdapter;
  private readonly paymentProviders: PaymentProviderRegistry;
  private readonly audit: AuditWritePort;

  constructor({ drizzle, payment, paymentProviders, audit }: WalletAssetServiceDeps) {
    this.drizzle = drizzle;
    this.payment = payment;
    this.paymentProviders = paymentProviders;
    this.audit = audit;
  }

  async list(): Promise<WalletAsset[]> {
    const rows = await this.drizzle.db
      .select()
      .from(walletAsset)
      .orderBy(asc(walletAsset.currency), asc(walletAsset.network));
    return rows.map(toWalletAssetDto);
  }

  listEnabled(): Promise<PublicWalletAsset[]> {
    return this.drizzle.db
      .select(PUBLIC_ASSET_COLUMNS)
      .from(walletAsset)
      .where(or(eq(walletAsset.depositEnabled, true), eq(walletAsset.withdrawalEnabled, true)))
      .orderBy(asc(walletAsset.currency), asc(walletAsset.network));
  }

  async get(currency: string, network: string): Promise<WalletAsset | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(walletAsset)
      .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)));
    return row ? toWalletAssetDto(row) : null;
  }

  private async describe({
    currency,
    network,
    providerAssetId,
    providerName,
  }: {
    currency: string;
    network: string;
    providerAssetId: WalletAsset['providerAssetId'];
    providerName: string | null;
  }): Promise<WalletAssetMetadata> {
    const adapter = this.assetAdapter(providerName);
    if (!adapter.describeAsset) {
      this.assertAdapterSupports(adapter, currency, network);
      return UNDESCRIBED_ASSET;
    }
    let description: PaymentAssetDescription | null;
    try {
      description = PaymentAssetDescriptionSchema.nullable().parse(
        await adapter.describeAsset(providerAssetId),
      );
    } catch (err) {
      logger.error({ err, providerAssetId, providerName }, 'wallet asset description failed');
      throw new WalletAssetProviderUnavailableError();
    }
    if (!description) {
      throw new WalletAssetUnsupportedError();
    }
    const { currency: describedCurrency, network: describedNetwork, ...metadata } = description;
    if (describedCurrency !== currency || describedNetwork !== network) {
      throw new WalletAssetMismatchError();
    }
    return metadata;
  }

  private assetAdapter(providerName: string | null): PaymentAdapter {
    return (
      (providerName ? this.paymentProviders.get(providerName)?.adapter : undefined) ?? this.payment
    );
  }

  private assertAdapterSupports(adapter: PaymentAdapter, currency: string, network: string) {
    if (adapter.supportsAsset && !adapter.supportsAsset(currency, network)) {
      throw new WalletAssetUnsupportedError();
    }
  }

  private async replaceProviderAsset(
    currency: string,
    network: string,
    providerAssetId: WalletAsset['providerAssetId'],
  ): Promise<{ replaces: WalletAsset; metadata: Partial<WalletAssetMetadata> }> {
    const replaces = await this.get(currency, network);
    if (!replaces) {
      throw new WalletAssetNotFoundError(`${currency}/${network}`);
    }
    const { providerName } = replaces;
    if (replaces.providerAssetId === providerAssetId) {
      const adapter = this.assetAdapter(providerName);
      if (!adapter.describeAsset) {
        this.assertAdapterSupports(adapter, currency, network);
      }
      return { replaces, metadata: {} };
    }
    return {
      replaces,
      metadata: await this.describe({
        currency,
        network,
        providerAssetId,
        providerName,
      }),
    };
  }

  private async assertNoneInFlight(
    txn: DrizzleTx,
    currency: string,
    network: string,
    type?: WalletTransactionType,
  ) {
    const [inFlight] = await txn
      .select({ n: count() })
      .from(walletTransaction)
      .where(
        and(
          eq(walletTransaction.currency, currency),
          eq(walletTransaction.network, network),
          inArray(walletTransaction.status, [...IN_FLIGHT_TRANSACTION_STATUSES]),
          type && eq(walletTransaction.type, type),
        ),
      );
    if ((inFlight?.n ?? 0) > 0) {
      throw new WalletAssetHasInFlightTransactionsError();
    }
  }

  private assertProviderNameValid(providerName: string | undefined) {
    if (providerName !== undefined && !this.paymentProviders.names().includes(providerName)) {
      throw new WalletAssetUnknownProviderError();
    }
  }

  async create(
    adminId: User['id'],
    input: CreateWalletAssetInput,
    meta?: ClientMeta,
  ): Promise<WalletAsset> {
    this.assertProviderNameValid(input.providerName);
    const metadata = await this.describe({
      currency: input.currency,
      network: input.network,
      providerAssetId: input.providerAssetId,
      providerName: input.providerName ?? null,
    });
    return this.drizzle.db.transaction(async (txn) => {
      const rows = await withAssetCatalogLock(txn, input.currency, 'exclusive', () =>
        txn
          .insert(walletAsset)
          .values({
            ...input,
            ...metadata,
            networkLabel: input.networkLabel ?? metadata.networkLabel,
          })
          .onConflictDoNothing()
          .returning(),
      );
      const asset = toWalletAssetDto(findOneOrThrow(rows, new WalletAssetAlreadyExistsError()));
      if (metadata.decimals !== null) {
        await this.assertNoneInFlight(txn, input.currency, input.network, 'withdrawal');
      }
      await this.audit.recordInTransaction(txn, {
        actorId: adminId,
        actorType: 'admin',
        action: 'wallet.wallet_asset.created',
        resourceType: 'wallet_asset',
        resourceId: asset.id,
        before: null,
        after: asset,
        ...meta,
      });
      return asset;
    });
  }

  async update(
    adminId: User['id'],
    { currency, network, ...changes }: UpdateWalletAssetInput,
    meta?: ClientMeta,
  ): Promise<WalletAsset> {
    const replacement =
      changes.providerAssetId === undefined
        ? undefined
        : await this.replaceProviderAsset(currency, network, changes.providerAssetId);
    return this.drizzle.db.transaction(async (txn) => {
      const [before] = await txn
        .select()
        .from(walletAsset)
        .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)))
        .for('update');
      if (!before) {
        throw new WalletAssetNotFoundError(`${currency}/${network}`);
      }
      if (
        replacement &&
        (before.id !== replacement.replaces.id ||
          before.providerAssetId !== replacement.replaces.providerAssetId)
      ) {
        throw new WalletAssetChangedError();
      }
      if (replacement && before.providerAssetId !== changes.providerAssetId) {
        await this.assertNoneInFlight(txn, currency, network, 'withdrawal');
      }
      const rows = await txn
        .update(walletAsset)
        .set({
          ...changes,
          ...replacement?.metadata,
          networkLabel:
            changes.networkLabel ??
            before.networkLabel ??
            replacement?.metadata.networkLabel ??
            null,
        })
        .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)))
        .returning();
      const asset = toWalletAssetDto(
        findOneOrThrow(rows, new WalletAssetNotFoundError(`${currency}/${network}`)),
      );
      await this.audit.recordInTransaction(txn, {
        actorId: adminId,
        actorType: 'admin',
        action: 'wallet.wallet_asset.updated',
        resourceType: 'wallet_asset',
        resourceId: asset.id,
        before: toWalletAssetDto(before),
        after: asset,
        ...meta,
      });
      return asset;
    });
  }

  async delete(
    adminId: User['id'],
    currency: string,
    network: string,
    meta?: ClientMeta,
  ): Promise<boolean> {
    return this.drizzle.db.transaction(async (txn) => {
      const [before] = await txn
        .select()
        .from(walletAsset)
        .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)))
        .for('update');
      if (!before) {
        return false;
      }
      const held = await txn
        .select({ id: walletBalance.id })
        .from(walletBalance)
        .where(and(eq(walletBalance.currency, currency), sql`${walletBalance.amount} > 0`))
        .for('update');
      if (held.length > 0) {
        throw new WalletAssetInUseError();
      }
      const [issued] = await txn
        .select({ n: count() })
        .from(walletDepositAddress)
        .where(
          and(
            eq(walletDepositAddress.currency, currency),
            eq(walletDepositAddress.network, network),
          ),
        );
      if ((issued?.n ?? 0) > 0) {
        throw new WalletAssetHasIssuedAddressesError();
      }
      await this.assertNoneInFlight(txn, currency, network);
      await txn
        .delete(walletAsset)
        .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)));
      await this.audit.recordInTransaction(txn, {
        actorId: adminId,
        actorType: 'admin',
        action: 'wallet.wallet_asset.deleted',
        resourceType: 'wallet_asset',
        resourceId: before.id,
        before: toWalletAssetDto(before),
        after: null,
        ...meta,
      });
      return true;
    });
  }
}
