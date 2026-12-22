import { noArrayMutation } from './functional/no-array-mutation.mjs';
import { noClass } from './functional/no-class.mjs';
import { noLet } from './functional/no-let.mjs';
import { noPropertyAssignment } from './functional/no-property-assignment.mjs';

export default {
  meta: { name: 'oss-functional' },
  rules: {
    'no-class': noClass,
    'no-let': noLet,
    'no-array-mutation': noArrayMutation,
    'no-property-assignment': noPropertyAssignment,
  },
};
