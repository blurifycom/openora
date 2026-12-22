export const DECIMAL_ODDS = /^\d+(?:\.\d+)?$/;

type Exact = { digits: bigint; scale: number };

export const EXACT_ONE: Exact = { digits: 1n, scale: 0 };

export function timesDecimal(product: Exact, decimal: string): Exact {
  const [whole, fraction = ''] = decimal.split('.');
  return {
    digits: product.digits * BigInt(`${whole}${fraction}`),
    scale: product.scale + fraction.length,
  };
}

export function compareExact(a: Exact, b: Exact): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.digits * 10n ** BigInt(scale - a.scale);
  const right = b.digits * 10n ** BigInt(scale - b.scale);
  return left === right ? 0 : left > right ? 1 : -1;
}
