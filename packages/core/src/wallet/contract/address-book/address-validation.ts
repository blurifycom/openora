const BASE58_LEGACY = '[a-km-zA-HJ-NP-Z1-9]{25,39}';

const ADDRESS_PATTERN_BY_NETWORK: Record<string, RegExp> = {
  SEGWIT: new RegExp(`^((bc1|tb1|bcrt1)[a-z0-9]{25,87}|[13mn2]${BASE58_LEGACY})$`),
  BITCOIN_CASH: new RegExp(`^((bitcoincash:|bchtest:)?[qp][a-z0-9]{41}|[13mn2]${BASE58_LEGACY})$`),
  LITECOIN: new RegExp(`^((ltc1|tltc1)[a-z0-9]{25,87}|[LM3Qmn2]${BASE58_LEGACY})$`),
  DOGECOIN: new RegExp(`^[DA9nm2][a-km-zA-HJ-NP-Z1-9]{25,39}$`),
  XRP_LEDGER: /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/,
  ERC20: /^0x[a-fA-F0-9]{40}$/,
  BEP20: /^0x[a-fA-F0-9]{40}$/,
  TRC20: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  SOLANA: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
};

const BECH32_HRPS_BY_NETWORK: Record<string, readonly string[]> = {
  SEGWIT: ['bc', 'tb', 'bcrt'],
  LITECOIN: ['ltc', 'tltc'],
};

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

const BECH32_GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3] as const;

const BECH32_CHECKSUM = 1;

const BECH32M_CHECKSUM = 0x2bc830a3;

const BECH32_CHECKSUM_CHARS = 6;

const MAX_WITNESS_VERSION = 16;

const V0_PROGRAM_CHARS = [32, 52];

function bech32Polymod(values: readonly number[]): number {
  return values.reduce((checksum, value) => {
    const top = checksum >> 25;
    return BECH32_GENERATOR.reduce(
      (next, generator, bit) => (((top >> bit) & 1) === 0 ? next : next ^ generator),
      ((checksum & 0x1ffffff) << 5) ^ value,
    );
  }, 1);
}

function hasValidBech32Checksum(address: string, hrp: string): boolean {
  const data = Array.from(address.slice(hrp.length + 1), (char) => BECH32_CHARSET.indexOf(char));
  if (data.includes(-1) || data.length <= BECH32_CHECKSUM_CHARS) {
    return false;
  }
  const witnessVersion = data[0] ?? -1;
  if (witnessVersion < 0 || witnessVersion > MAX_WITNESS_VERSION) {
    return false;
  }
  const programChars = data.length - 1 - BECH32_CHECKSUM_CHARS;
  if (witnessVersion === 0 && !V0_PROGRAM_CHARS.includes(programChars)) {
    return false;
  }
  const expanded = [
    ...Array.from(hrp, (char) => char.charCodeAt(0) >> 5),
    0,
    ...Array.from(hrp, (char) => char.charCodeAt(0) & 31),
    ...data,
  ];
  return bech32Polymod(expanded) === (witnessVersion === 0 ? BECH32_CHECKSUM : BECH32M_CHECKSUM);
}

export function isWalletAddressValidForNetwork(address: string, network: string): boolean {
  const key = network.toUpperCase();
  const pattern = ADDRESS_PATTERN_BY_NETWORK[key];
  if (!pattern) {
    return address.length >= 8 && address.length <= 128;
  }
  const lowered = address.toLowerCase();
  const hrp = BECH32_HRPS_BY_NETWORK[key]?.find((prefix) => lowered.startsWith(`${prefix}1`));
  const candidate = hrp !== undefined && address === address.toUpperCase() ? lowered : address;
  if (!pattern.test(candidate)) {
    return false;
  }
  return hrp === undefined || hasValidBech32Checksum(candidate, hrp);
}
