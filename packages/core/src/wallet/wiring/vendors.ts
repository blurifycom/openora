import { DRIZZLE, EVENT_BUS, optionalPort } from '@openora/core/server';
import {
  AUDIT_WRITER,
  CACHE,
  GEO_CHECK_COMMANDS,
  ON_RAMP_ADAPTER,
  ON_RAMP_WEBHOOK_VERIFIER,
  RATE_LIMITER,
  SWAP_ADAPTER,
  SWAP_WEBHOOK_VERIFIER,
  type PlatformConfig,
} from '@openora/core/contracts';
import { createOnRampDeps } from '../service/on-ramp/deps.js';
import { type WalletDeps } from '../service/shared/deps.js';
import { createSwapDeps } from '../service/swap/deps.js';
import { bonusFundLocksOf, type WalletContainer } from './shared.js';
import { walletLogger } from '../service/shared/deps.js';
import { type WalletServices } from './services.js';

type VendorSources = {
  services: WalletServices;
  platformConfig: PlatformConfig | undefined;
};

export function swapPortsOf(c: WalletContainer, { services, platformConfig }: VendorSources) {
  const swapAdapter = optionalPort(c, SWAP_ADAPTER);
  const swapVerifier = optionalPort(c, SWAP_WEBHOOK_VERIFIER);
  const swap = swapAdapter
    ? createSwapDeps({
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        adapter: swapAdapter,
        audit: c.get(AUDIT_WRITER),
        platformConfig,
        limiter: c.get(RATE_LIMITER),
        bonusFundLocks: bonusFundLocksOf(c),
        turnover: services.turnover.of(c),
      })
    : undefined;
  const swapWebhook =
    swapAdapter?.parseWebhook && swapVerifier
      ? {
          verify: swapVerifier.verify.bind(swapVerifier),
          parse: swapAdapter.parseWebhook.bind(swapAdapter),
        }
      : undefined;
  return { swap, swapWebhook };
}

export function onRampPortsOf(
  c: WalletContainer,
  { services, wallet }: VendorSources & { wallet: WalletDeps },
) {
  const onRampAdapter = optionalPort(c, ON_RAMP_ADAPTER);
  const onRampVerifier = c.has(ON_RAMP_WEBHOOK_VERIFIER)
    ? c.get(ON_RAMP_WEBHOOK_VERIFIER)
    : undefined;
  const geoCheck = optionalPort(c, GEO_CHECK_COMMANDS);
  if (onRampAdapter && !geoCheck) {
    walletLogger.warn('on-ramp vendor bound without GEO_CHECK_COMMANDS - on-ramp is off');
  }
  const onRamp =
    onRampAdapter && geoCheck
      ? createOnRampDeps({
          drizzle: c.get(DRIZZLE),
          wallet,
          adapter: onRampAdapter,
          audit: c.get(AUDIT_WRITER),
          playEligibility: services.playEligibility.of(c),
          geoCheck,
          limiter: c.get(RATE_LIMITER),
          cache: optionalPort(c, CACHE),
        })
      : undefined;
  const onRampWebhook =
    onRampAdapter && onRampVerifier
      ? {
          verify: onRampVerifier.verify.bind(onRampVerifier),
          parse: onRampAdapter.parseWebhook.bind(onRampAdapter),
        }
      : undefined;
  return { onRamp, onRampWebhook };
}
