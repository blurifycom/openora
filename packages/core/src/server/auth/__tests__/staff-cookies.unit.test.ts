import { describe, expect, it } from 'vitest';
import { hostOnlyStaffCookies } from '../staff-cookies.js';

const AUTH_COOKIES = new Set([
  'better-auth.session_token',
  '__Secure-better-auth.session_token',
  '__Secure-better-auth.session_data',
]);

describe('hostOnlyStaffCookies', () => {
  it('strips Domain from a __Secure- auth cookie of a staff response', () => {
    expect(
      hostOnlyStaffCookies(
        'admin',
        ['__Secure-better-auth.session_token=t; Max-Age=60; Domain=example.test; Path=/; Secure'],
        AUTH_COOKIES,
      ),
    ).toEqual(['__Secure-better-auth.session_token=t; Max-Age=60; Path=/; Secure']);
  });

  it('strips a mixed-case domain attribute', () => {
    expect(
      hostOnlyStaffCookies(
        'admin',
        ['better-auth.session_token=t; Path=/;DoMaIn=.example.test; HttpOnly'],
        AUTH_COOKIES,
      ),
    ).toEqual(['better-auth.session_token=t; Path=/; HttpOnly']);
  });

  it('strips Domain from a deletion cookie', () => {
    expect(
      hostOnlyStaffCookies(
        'admin',
        ['__Secure-better-auth.session_data=; Max-Age=0; Domain=example.test; Path=/'],
        AUTH_COOKIES,
      ),
    ).toEqual(['__Secure-better-auth.session_data=; Max-Age=0; Path=/']);
  });

  it('keeps a cookie that has no Domain', () => {
    const cookies = ['better-auth.session_token=t; Path=/; HttpOnly'];
    expect(hostOnlyStaffCookies('admin', cookies, AUTH_COOKIES)).toEqual(cookies);
  });

  it('leaves a cookie that is not an auth cookie unchanged', () => {
    const cookies = ['better-auth.two_factor=c; Domain=example.test; Path=/'];
    expect(hostOnlyStaffCookies('admin', cookies, AUTH_COOKIES)).toEqual(cookies);
  });

  it('returns an empty list for no cookies', () => {
    expect(hostOnlyStaffCookies('admin', [], AUTH_COOKIES)).toEqual([]);
  });

  it.each(['player', undefined])('leaves the cookies of role %s unchanged', (role) => {
    const cookies = ['better-auth.session_token=t; Domain=example.test; Path=/'];
    expect(hostOnlyStaffCookies(role, cookies, AUTH_COOKIES)).toEqual(cookies);
  });
});
