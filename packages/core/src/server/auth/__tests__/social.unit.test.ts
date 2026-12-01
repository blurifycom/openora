import { describe, expect, it } from 'vitest';
import {
  enabledSocialProviders,
  normalizeSocialRedirect,
  resolveSocialAuthConfig,
  toSocialSignInError,
} from '../social.js';

const BASE_ENV = {
  AUTH_BASE_URL: 'https://api.example.test',
  CORS_ORIGINS: 'https://play.example.test, *',
} as const;
const CONFIG = {
  baseURL: 'https://api.example.test',
  trustedOrigins: ['https://play.example.test'],
} as const;

describe('resolveSocialAuthConfig', () => {
  it('stays off when no provider has both credentials', () => {
    expect(resolveSocialAuthConfig({ ...BASE_ENV, GOOGLE_CLIENT_ID: 'id' })).toBeUndefined();
  });

  it('enables only the providers whose id and secret are both set', () => {
    const config = resolveSocialAuthConfig({
      ...BASE_ENV,
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsecret',
      X_CLIENT_ID: 'xid',
      X_CLIENT_SECRET: ' ',
    });
    expect(enabledSocialProviders(config)).toEqual(['google']);
    expect(config?.trustedOrigins).toEqual(['https://play.example.test']);
  });

  it('lists both providers when both are configured', () => {
    const config = resolveSocialAuthConfig({
      ...BASE_ENV,
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsecret',
      X_CLIENT_ID: 'xid',
      X_CLIENT_SECRET: 'xsecret',
    });
    expect(enabledSocialProviders(config)).toEqual(['google', 'twitter']);
  });

  it('refuses credentials without a public api origin', () => {
    expect(() =>
      resolveSocialAuthConfig({
        CORS_ORIGINS: 'https://a.test',
        X_CLIENT_ID: 'x',
        X_CLIENT_SECRET: 'y',
      }),
    ).toThrow(/AUTH_BASE_URL/);
  });

  it('refuses credentials without a trusted web origin', () => {
    expect(() =>
      resolveSocialAuthConfig({
        AUTH_BASE_URL: 'https://api.test',
        CORS_ORIGINS: '*',
        X_CLIENT_ID: 'x',
        X_CLIENT_SECRET: 'y',
      }),
    ).toThrow(/CORS_ORIGINS/);
  });

  it('lists nothing when social sign-in is off', () => {
    expect(enabledSocialProviders(undefined)).toEqual([]);
  });
});

describe('toSocialSignInError', () => {
  it.each([
    ['account_not_linked', 'account_not_linked'],
    ['unable_to_link_account', 'account_not_linked'],
    ['signup_disabled', 'registration_unavailable'],
    ['email_not_found', 'email_not_found'],
    ['two_factor_required', 'two_factor_required'],
    ['invalid_code', 'unknown'],
    ['state_mismatch', 'unknown'],
  ] as const)('maps %s to %s', (code, expected) => {
    expect(toSocialSignInError(code)).toBe(expected);
  });
});

describe('normalizeSocialRedirect', () => {
  it('passes a success redirect through', () => {
    expect(normalizeSocialRedirect('https://play.example.test/welcome', CONFIG)).toBe(
      'https://play.example.test/welcome',
    );
  });

  it('maps the error code and drops the provider description', () => {
    const target = new URL(
      normalizeSocialRedirect(
        'https://play.example.test/sign-in?error=unable_to_link_account&error_description=raw',
        CONFIG,
      ),
    );
    expect(target.searchParams.get('error')).toBe('account_not_linked');
    expect(target.searchParams.has('error_description')).toBe(false);
  });

  it('keeps the email only for a verification redirect', () => {
    const kept = new URL(
      normalizeSocialRedirect(
        'https://play.example.test/sign-in?error=email_verification_required&email=a%40b.test',
        CONFIG,
      ),
    );
    expect(kept.searchParams.get('email')).toBe('a@b.test');
    const dropped = new URL(
      normalizeSocialRedirect(
        'https://play.example.test/sign-in?error=account_restricted&email=a%40b.test',
        CONFIG,
      ),
    );
    expect(dropped.searchParams.has('email')).toBe(false);
  });

  it('keeps a known delivery method only for a two-factor redirect', () => {
    for (const method of ['app', 'email'] as const) {
      const kept = new URL(
        normalizeSocialRedirect(
          `https://play.example.test/sign-in?error=two_factor_required&twoFactorMethod=${method}`,
          CONFIG,
        ),
      );
      expect(kept.searchParams.get('error')).toBe('two_factor_required');
      expect(kept.searchParams.get('twoFactorMethod')).toBe(method);
    }
    const otherCode = new URL(
      normalizeSocialRedirect(
        'https://play.example.test/sign-in?error=account_restricted&twoFactorMethod=email',
        CONFIG,
      ),
    );
    expect(otherCode.searchParams.has('twoFactorMethod')).toBe(false);
    const unknownMethod = new URL(
      normalizeSocialRedirect(
        'https://play.example.test/sign-in?error=two_factor_required&twoFactorMethod=pigeon',
        CONFIG,
      ),
    );
    expect(unknownMethod.searchParams.has('twoFactorMethod')).toBe(false);
  });

  it('sends the api error page to the first trusted origin', () => {
    expect(
      normalizeSocialRedirect(
        'https://api.example.test/api/auth/error?error=state_not_found',
        CONFIG,
      ),
    ).toBe('https://play.example.test/?error=unknown');
  });
});
