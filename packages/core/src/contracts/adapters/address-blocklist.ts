import { createToken, type Token } from './token.js';

export const ADDRESS_BLOCKED_REASON = 'address_blocked';

export type AddressBlocklist = {
  isBlocked(ipAddress: string): Promise<boolean>;
};

export const ADDRESS_BLOCKLIST: Token<AddressBlocklist> = createToken('ADDRESS_BLOCKLIST');
