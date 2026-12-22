import { createDomainError, hasProfanity } from '@openora/core/server';

export const UsernameBlockedError = createDomainError<[]>(
  { name: 'UsernameBlockedError', code: 'BAD_REQUEST' },
  () => 'Username is not allowed',
  { reason: 'prohibited_language', field: 'username' },
);

const BUILT_IN_RESERVED_USERNAMES = [
  'admin',
  'admins',
  'administrator',
  'sysadmin',
  'superuser',
  'root',
  'system',
  'support',
  'helpdesk',
  'help',
  'moderator',
  'moderators',
  'mod',
  'mods',
  'staff',
  'official',
  'security',
  'operator',
  'owner',
  'compliance',
  'cashier',
  'billing',
  'payments',
  'webmaster',
  'postmaster',
  'noreply',
  'bot',
] as const;

function toWords(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
    .join(' ');
}

const foldLookalikes = (words: string) => words.replaceAll('i', 'l');

export function isReserved(words: string, operatorReserved: readonly string[]) {
  const padded = ` ${foldLookalikes(words)} `;
  return [...BUILT_IN_RESERVED_USERNAMES, ...operatorReserved]
    .map((entry) => foldLookalikes(toWords(entry)))
    .some((entry) => entry && padded.includes(` ${entry} `));
}

function splitJoinedWords(value: string) {
  return value.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
}

function splitAfterCapitals(value: string) {
  return value.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu}{2,})(?=\p{Ll})/gu, '$1 ');
}

function asDisplayed(value: string) {
  return value.replace(/(?<=\p{Lu}l*)l(?=l*\p{Lu})/gu, 'I').replace(/(?<=\p{Ll}I*)I/gu, 'l');
}

function readingsOf(username: string) {
  return [username, asDisplayed(username)].flatMap((reading) => [
    toWords(reading),
    toWords(splitJoinedWords(reading)),
  ]);
}

function capitalRunReadingsOf(username: string) {
  return [username, asDisplayed(username)].map((reading) => toWords(splitAfterCapitals(reading)));
}

export function isUsernameAllowed(username: string, operatorReserved: readonly string[] = []) {
  return (
    readingsOf(username).every(
      (words) => !hasProfanity(words) && !isReserved(words, operatorReserved),
    ) && capitalRunReadingsOf(username).every((words) => !isReserved(words, operatorReserved))
  );
}

export const isSameUsername = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function assertUsernameAllowed(username: string, operatorReserved?: readonly string[]) {
  if (!isUsernameAllowed(username, operatorReserved)) {
    throw new UsernameBlockedError();
  }
}
