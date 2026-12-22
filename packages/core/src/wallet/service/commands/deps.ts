import {
  type PlatformConfig,
  type RgLimitsPort,
  type BonusWageringCommands,
  type BonusGrantCommands,
  type BonusFundLockCommands,
  type IdentityReader,
  type PlayEligibilityPort,
  type AuditWritePort,
  isTurnoverEnabled,
  resolveWalletTurnoverConfig,
} from '@openora/core/contracts';
import { balanceKey } from '../shared/balance-key.js';
import type { WalletTurnoverDeps } from '../turnover/deps.js';

export type WalletCommandsPorts = {
  platformConfig?: PlatformConfig;
  rgLimits?: RgLimitsPort;
  bonusWagering?: BonusWageringCommands;
  bonusGrants?: BonusGrantCommands;
  bonusFundLocks?: BonusFundLockCommands;
  identityReader?: IdentityReader;
  turnover?: () => WalletTurnoverDeps;
};

export type WalletCommandsDeps = {
  playEligibility: PlayEligibilityPort;
  audit: AuditWritePort;
  ports: WalletCommandsPorts;
  significantAmountThresholds: ReadonlyMap<string, string>;
  turnoverOn: boolean;
};

export function createWalletCommandsDeps(
  playEligibility: PlayEligibilityPort,
  audit: AuditWritePort,
  ports: WalletCommandsPorts = {},
): WalletCommandsDeps {
  return {
    playEligibility,
    audit,
    ports,
    significantAmountThresholds: new Map(
      Object.entries(ports.platformConfig?.wallet?.significantAmountThresholds ?? {}).map(
        ([currency, threshold]) => [balanceKey(currency), threshold],
      ),
    ),
    turnoverOn: isTurnoverEnabled(resolveWalletTurnoverConfig(ports.platformConfig?.wallet)),
  };
}

export function activeTurnover(deps: WalletCommandsDeps): WalletTurnoverDeps | undefined {
  return deps.turnoverOn ? deps.ports.turnover?.() : undefined;
}
