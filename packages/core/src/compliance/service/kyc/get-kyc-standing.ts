import { eq, desc } from 'drizzle-orm';
import { type User, type KycTier, normalizeKycStatus } from '@openora/core/contracts';
import type { PlayerKycView } from '../../contract/index.js';
import { kycVerification } from '../../schema/index.js';
import { isSupersededKycSubmission } from '../kyc-submission/is-standing-kyc-verification.js';
import type { KycDeps } from './deps.js';
import { toKycDto } from './to-kyc-dto.js';
import { toStandingVerification } from './to-standing-verification.js';

export async function getKycForPlayer(deps: KycDeps, userId: User['id']): Promise<PlayerKycView> {
  const rows = await deps.drizzle.db
    .select()
    .from(kycVerification)
    .where(eq(kycVerification.userId, userId))
    .orderBy(desc(kycVerification.createdAt));
  const viewOf = (tier: KycTier) => {
    const history = rows.filter((row) => row.tier === tier);
    const current = history.find((row) => !isSupersededKycSubmission(row));
    return { current: current ? toKycDto(current) : null, history: history.map(toKycDto) };
  };
  return { basic: viewOf('basic'), advanced: viewOf('advanced') };
}

export async function getKycStanding(deps: KycDeps, userId: User['id']) {
  const [kycStatus, view] = await Promise.all([
    deps.identityReader.getPlayerKycStatusByUserId(userId),
    getKycForPlayer(deps, userId),
  ]);
  if (!kycStatus) {
    return null;
  }
  return {
    kycStatus: normalizeKycStatus(kycStatus),
    basic: view.basic.current ? toStandingVerification(view.basic.current) : null,
    advanced: view.advanced.current ? toStandingVerification(view.advanced.current) : null,
    basicDecisionReason: view.basic.current?.decisionReason ?? null,
    advancedDecisionReason: view.advanced.current?.decisionReason ?? null,
  };
}
