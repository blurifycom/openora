import { moneyDivide, moneyScaleBy, moneyAdd } from '@openora/core/server';

export function rankedRakeback({
  base,
  ratePercent,
  upliftPercent,
}: {
  base: string;
  ratePercent: string;
  upliftPercent: string;
}): string {
  return moneyDivide(
    moneyScaleBy(moneyScaleBy(base, ratePercent), moneyAdd('100', upliftPercent)),
    '10000',
  );
}
