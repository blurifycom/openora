import { moneyDivide, moneyScaleBy, houseEdge } from '@openora/core/server';

export function unrankedRakeback({
  realAmount,
  rtp,
  ratePercent,
}: {
  realAmount: string;
  rtp?: string | null;
  ratePercent: string;
}): string {
  return moneyDivide(moneyScaleBy(houseEdge(realAmount, rtp), ratePercent), '100');
}
