import {
  type SportsbookProviderBetStatus,
  SportsbookProviderBetStatusSchema,
} from '@openora/core/contracts';
import { createLogger } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { SportsbookProviderUnavailableError } from '../session/session.errors.js';
import { SportsbookAlignProviderError } from './bet.errors.js';
import type { AlignDeps } from './bet.types.js';

const logger = createLogger('sportsbook');

export async function observeBet(
  deps: AlignDeps,
  bet: SportsbookBetRow,
): Promise<SportsbookProviderBetStatus> {
  const provider = deps.provider;
  if (!provider) {
    throw new SportsbookProviderUnavailableError();
  }
  if (provider.name !== bet.provider) {
    throw new SportsbookAlignProviderError();
  }
  if (!provider.getBetStatus) {
    throw new SportsbookProviderUnavailableError();
  }
  try {
    return SportsbookProviderBetStatusSchema.parse(
      await provider.getBetStatus({ providerBetId: bet.providerBetId }),
    );
  } catch (err) {
    logger.warn({ err, betId: bet.id }, 'sportsbook: provider bet status lookup failed');
    throw new SportsbookProviderUnavailableError();
  }
}
