import type { WalletCommands } from '@openora/core/contracts';
import type { ConvertedTransferGrant } from '../../contract/index.js';

export type Logger = { error: (obj: object, msg: string) => void };

export type WalletPorts = Required<
  Pick<WalletCommands, 'credit' | 'movableFunds' | 'addTurnoverRequirement'>
>;

export type Outcome = ConvertedTransferGrant | 'open_round' | null;
