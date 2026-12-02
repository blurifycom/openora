import { DRIZZLE } from '@openora/core/server';
import type { CoreTokenCatalog, Plugin, TypedContainer } from '@openora/core/server';
import {
  PLAYER_PROVISIONING,
  PROFILE_UPDATE_POLICY,
  WALLET_READER,
  EXCHANGE_RATE_READER,
  AUDIT_WRITER,
  PLATFORM_CONFIG,
  RATE_LIMITER,
  USER_COMMANDS,
  resolveDisplayCurrencies,
  resolveMinPlayerAge,
} from '@openora/core/contracts';
import { ProfileService } from './service/profile.service.js';
import { createProfileRouter } from './router/index.js';

const makeProfileService = (c: TypedContainer<CoreTokenCatalog>) =>
  new ProfileService({
    drizzle: c.get(DRIZZLE),
    walletReader: c.get(WALLET_READER),
    exchangeRateReader: c.get(EXCHANGE_RATE_READER),
    audit: c.get(AUDIT_WRITER),
    userCommands: c.get(USER_COMMANDS),
    limiter: c.get(RATE_LIMITER),
    supportedDisplayCurrencies: resolveDisplayCurrencies(c.get(PLATFORM_CONFIG).displayCurrencies),
    minPlayerAge: resolveMinPlayerAge(c.get(PLATFORM_CONFIG)),
    reservedUsernames: c.get(PLATFORM_CONFIG).reservedUsernames,
    updatePolicy: c.has(PROFILE_UPDATE_POLICY) ? c.get(PROFILE_UPDATE_POLICY) : null,
  });

export default {
  id: 'profile',
  dependsOn: ['audit', 'identity'],
  requiresPorts: [WALLET_READER, EXCHANGE_RATE_READER],
  optionalPorts: [
    { port: PROFILE_UPDATE_POLICY, without: 'every valid profile update is written' },
  ],
  register(ctx) {
    ctx.provide(PLAYER_PROVISIONING, makeProfileService);
    ctx.routers.add('profile', (c) => createProfileRouter(makeProfileService(c)));
  },
} as const satisfies Plugin<CoreTokenCatalog>;
