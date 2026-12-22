import type { RakebackBasis } from '@openora/core/contracts';
import { houseEdge } from '@openora/core/server';

export function rakebackBase(realAmount: string, basis: RakebackBasis, rtp?: string): string {
  return basis === 'stake' ? realAmount : houseEdge(realAmount, rtp);
}
