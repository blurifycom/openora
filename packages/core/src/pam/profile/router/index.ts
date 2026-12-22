import { getUserId, implementContract } from '@openora/core/server';
import { profileContract } from '../contract/index.js';
import { getMyProfile, type ProfileDeps } from '../service/get-profile.service.js';
import { updateMyProfile } from '../service/update-profile.service.js';
import {
  getMyDisplayCurrency,
  setMyDisplayCurrency,
  setMyDisplayDecimalPlaces,
} from '../service/display-currency.service.js';

export function createProfileRouter(profile: ProfileDeps) {
  const os = implementContract(profileContract);

  return os.router({
    get: os.get.handler(({ context }) => getMyProfile(profile, getUserId(context))),

    update: os.update.handler(({ input, context }) =>
      updateMyProfile(profile, getUserId(context), input),
    ),

    getDisplayCurrency: os.getDisplayCurrency.handler(({ context }) =>
      getMyDisplayCurrency(profile, getUserId(context)),
    ),

    setDisplayCurrency: os.setDisplayCurrency.handler(({ input, context }) =>
      setMyDisplayCurrency(profile, getUserId(context), input),
    ),

    setDisplayDecimalPlaces: os.setDisplayDecimalPlaces.handler(({ input, context }) =>
      setMyDisplayDecimalPlaces(profile, getUserId(context), input),
    ),
  });
}
