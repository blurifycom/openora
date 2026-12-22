export type SerializedRow<
  T extends Record<string, unknown>,
  StringifiedK extends keyof T = never,
> = Omit<T, StringifiedK> & { [P in StringifiedK]: string };

export type SerializeRowOptions<
  T extends Record<string, unknown>,
  DK extends keyof T,
  CK extends keyof T,
> = {
  dateFields?: readonly DK[];
  decimalFields?: readonly CK[];
};

export function serializeRow<
  T extends Record<string, unknown>,
  DK extends keyof T = never,
  CK extends keyof T = never,
>(row: T, opts: SerializeRowOptions<T, DK, CK> = {}): SerializedRow<T, DK | CK> {
  const { dateFields = [], decimalFields = [] } = opts;
  const source: Record<string, unknown> = row;
  const dates = dateFields.flatMap((key) => {
    const val = source[key as string];
    return val instanceof Date ? [[key as string, val.toISOString()] as const] : [];
  });
  const dated: Record<string, unknown> = { ...source, ...Object.fromEntries(dates) };
  const decimals = decimalFields.flatMap((key) => {
    const val = dated[key as string];
    return val === null || val === undefined ? [] : [[key as string, String(val)] as const];
  });

  return { ...dated, ...Object.fromEntries(decimals) } as SerializedRow<T, DK | CK>;
}
