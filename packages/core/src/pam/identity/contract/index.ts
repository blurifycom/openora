import { deviceContract } from './device.js';
import { emailContract } from './email.js';
import { loginContract } from './login.js';
import { passwordContract } from './password.js';
import { phoneContract } from './phone.js';
import { identityProfileContract } from './profile.js';
import { registrationContract } from './registration.js';
import { securityContract } from './security.js';
import { sessionContract } from './session.js';
import { socialAuthContract } from './social.js';
import { twoFactorContract } from './two-factor.js';

export * from './session.js';
export * from './device.js';
export * from './email.js';
export * from './login.js';
export * from './password.js';
export * from './phone.js';
export * from './profile.js';
export * from './registration.js';
export * from './security.js';
export * from './social.js';
export * from './two-factor.js';

export const identityContract = {
  ...deviceContract,
  ...emailContract,
  ...loginContract,
  ...passwordContract,
  ...phoneContract,
  ...identityProfileContract,
  ...registrationContract,
  ...securityContract,
  ...sessionContract,
  ...socialAuthContract,
  ...twoFactorContract,
};
