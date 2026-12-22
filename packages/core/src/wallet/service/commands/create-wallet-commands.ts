import type { PlayEligibilityPort, AuditWritePort, WalletCommands } from '@openora/core/contracts';
import { lockWallets } from '../ledger-row/lock-wallets.js';
import { movableFunds } from '../ledger-row/movable-funds.js';
import { closeRound } from './close-round.js';
import { correctionDebit } from './correction-debit.js';
import { addTurnoverRequirement, credit } from './credit.js';
import { debit } from './debit.js';
import {
  type WalletCommandsPorts,
  type WalletCommandsDeps,
  createWalletCommandsDeps,
} from './deps.js';
import { placeWithdrawalHold, releaseWithdrawalHold } from './place-withdrawal-hold.js';
import { reportUnconfirmedLaunch } from './report-unconfirmed-launch.js';

export function createWalletCommands(
  playEligibility: PlayEligibilityPort,
  audit: AuditWritePort,
  ports: WalletCommandsPorts = {},
): Required<WalletCommands> {
  const deps: WalletCommandsDeps = createWalletCommandsDeps(playEligibility, audit, ports);
  return {
    debit: (...args) => debit(deps, ...args),
    addTurnoverRequirement: (...args) => addTurnoverRequirement(deps, ...args),
    lockWallets,
    movableFunds: (...args) => movableFunds(deps, ...args),
    credit: (...args) => credit(deps, ...args),
    closeRound: (...args) => closeRound(deps, ...args),
    correctionDebit: (...args) => correctionDebit(deps, ...args),
    reportUnconfirmedLaunch: (...args) => reportUnconfirmedLaunch(deps, ...args),
    placeWithdrawalHold: (...args) => placeWithdrawalHold(deps, ...args),
    releaseWithdrawalHold: (...args) => releaseWithdrawalHold(deps, ...args),
  };
}
