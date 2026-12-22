import {
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js';

export function phoneMatchesCountryCallingCode(phone: string, country: string): boolean {
  const expected = callingCodeOf(country);
  return (
    expected !== undefined && parsePhoneNumberFromString(phone)?.countryCallingCode === expected
  );
}

function callingCodeOf(country: string) {
  try {
    return getCountryCallingCode(country as CountryCode);
  } catch {
    return undefined;
  }
}
