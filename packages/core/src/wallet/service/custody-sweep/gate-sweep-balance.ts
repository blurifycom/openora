import { moneyCompare, moneyScaleBy } from '@openora/core/server';

type SweepGateDecision = 'sweep' | 'dust' | 'fee' | 'ceiling';

export function gateSweepBalance(args: {
  amount: string;
  estimatedFee: string;
  dustThreshold: string;
  feeMultiple: string;
  sweepFeeCeiling: string | null;
  poolLiquidityFloor: string | null;
  poolBalance: string | null;
}): SweepGateDecision {
  if (moneyCompare(args.amount, args.dustThreshold) < 0) {
    return 'dust';
  }
  const feeFloor = moneyScaleBy(args.estimatedFee, args.feeMultiple);
  if (moneyCompare(args.amount, feeFloor) < 0) {
    return 'fee';
  }
  if (args.sweepFeeCeiling !== null && moneyCompare(args.estimatedFee, args.sweepFeeCeiling) > 0) {
    const poolBelowFloor =
      args.poolLiquidityFloor !== null &&
      args.poolBalance !== null &&
      moneyCompare(args.poolBalance, args.poolLiquidityFloor) < 0;
    if (!poolBelowFloor) {
      return 'ceiling';
    }
  }
  return 'sweep';
}
