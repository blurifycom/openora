import { oc } from '@orpc/contract';
import {
  RegisterInputSchema,
  RegisterOutputSchema,
  UsernameAvailabilityInputSchema,
  UsernameAvailabilityOutputSchema,
  RegistrationPolicySchema,
} from '@openora/core/contracts';

export const registrationContract = {
  register: oc
    .route({ method: 'POST', path: '/identity/register' })
    .input(RegisterInputSchema)
    .output(RegisterOutputSchema),

  usernameAvailable: oc
    .route({ method: 'GET', path: '/identity/username-available' })
    .input(UsernameAvailabilityInputSchema)
    .output(UsernameAvailabilityOutputSchema),

  registrationPolicy: oc
    .route({ method: 'GET', path: '/identity/registration-policy' })
    .output(RegistrationPolicySchema),
};
