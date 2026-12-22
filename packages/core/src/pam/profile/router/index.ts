import { implement } from '@orpc/server';
import { getUserId, mapErrors, type OssContext } from '@openora/core/server';
import { profileContract } from '../contract/index.js';
import {
  UnsupportedDisplayCurrencyError,
  PhoneCountryMismatchError,
  BioBlockedError,
  UnderageDateOfBirthError,
  DateOfBirthLockedError,
  ProfileUpdateRefusedError,
} from '../service/profile.errors.js';
import { getMyProfile, type ProfileDeps } from '../service/get-profile.service.js';
import { updateMyProfile } from '../service/update-profile.service.js';
import {
  getMyDisplayCurrency,
  setMyDisplayCurrency,
  setMyDisplayDecimalPlaces,
} from '../service/display-currency.service.js';
import { UsernameBlockedError } from '../../shared/username.js';

export function createProfileRouter(profile: ProfileDeps) {
  const os = implement(profileContract).$context<OssContext>();

  return os.router({
    get: os.get.handler(({ context }) => getMyProfile(profile, getUserId(context))),

    update: os.update.handler(({ input, context }) =>
      mapErrors(
        {
          BAD_REQUEST: [
            PhoneCountryMismatchError,
            UsernameBlockedError,
            BioBlockedError,
            UnderageDateOfBirthError,
            DateOfBirthLockedError,
          ],
          CONFLICT: ProfileUpdateRefusedError,
        },
        () => updateMyProfile(profile, getUserId(context), input),
      ),
    ),

    getDisplayCurrency: os.getDisplayCurrency.handler(({ context }) =>
      getMyDisplayCurrency(profile, getUserId(context)),
    ),

    setDisplayCurrency: os.setDisplayCurrency.handler(({ input, context }) =>
      mapErrors({ BAD_REQUEST: UnsupportedDisplayCurrencyError }, () =>
        setMyDisplayCurrency(profile, getUserId(context), input),
      ),
    ),

    setDisplayDecimalPlaces: os.setDisplayDecimalPlaces.handler(({ input, context }) =>
      setMyDisplayDecimalPlaces(profile, getUserId(context), input),
    ),
  });
}
