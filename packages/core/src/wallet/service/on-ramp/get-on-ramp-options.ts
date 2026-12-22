import {
  MINUTE_MS,
  type User,
  type ClientMeta,
  type OnRampOptions,
  OnRampOptionsSchema,
  OnRampVendorUnavailableError,
} from '@openora/core/contracts';
import { listEnabledWalletAssets } from '../asset/list-wallet-assets.js';
import { admitOnRamp } from './admit-on-ramp.js';
import { type OnRampDeps, assetKey } from './deps.js';

const OPTIONS_TTL_MS = MINUTE_MS;

export async function getOnRampOptions(
  deps: OnRampDeps,
  userId: User['id'],
  meta: ClientMeta,
): Promise<OnRampOptions> {
  const country = await admitOnRamp(deps, userId, meta);
  const [options, assets] = await Promise.all([
    vendorOptions(deps, country),
    listEnabledWalletAssets(deps.wallet),
  ]);
  const depositable = new Map(
    assets
      .filter((asset) => asset.depositEnabled)
      .map((asset) => [assetKey(asset.currency, asset.network), asset]),
  );
  return {
    fiats: options.fiats,
    assets: options.assets.flatMap((offered) => {
      const asset = depositable.get(assetKey(offered.currency, offered.network));
      return asset ? [{ currency: asset.currency, network: asset.network }] : [];
    }),
  };
}

export async function vendorOptions(
  deps: OnRampDeps,
  country: string | null,
): Promise<OnRampOptions> {
  const key = `wallet:on-ramp:options:${country ?? '-'}`;
  const cached = await deps.cache?.get<OnRampOptions>(key);
  if (cached) {
    return cached;
  }
  const parsed = OnRampOptionsSchema.safeParse(await deps.adapter.getOptions({ country }));
  if (!parsed.success) {
    throw new OnRampVendorUnavailableError({ cause: parsed.error });
  }
  await deps.cache?.set(key, parsed.data, { ttlMs: OPTIONS_TTL_MS });
  return parsed.data;
}
