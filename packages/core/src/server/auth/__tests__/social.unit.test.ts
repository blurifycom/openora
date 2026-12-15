import { runWithRequestState } from '@better-auth/core/context';
import { twitter } from 'better-auth/social-providers';
import { describe, expect, it } from 'vitest';
import {
  SOCIAL_CALLBACK_PATH,
  enabledSocialProviders,
  normalizeSocialRedirect,
  resolveSocialAuthConfig,
  socialBetterAuthOptions,
  toSocialSignInError,
  type SocialAuthOptions,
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

  it('never carries the email in a redirect', () => {
    const target = new URL(
      normalizeSocialRedirect(
        'https://play.example.test/sign-in?error=email_verification_required&email=a%40b.test',
        CONFIG,
      ),
    );
    expect(target.searchParams.get('error')).toBe('email_verification_required');
    expect(target.searchParams.has('email')).toBe(false);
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

const CREDENTIALS = { clientId: 'client-id', clientSecret: 'client-secret' } as const;

function socialOptions(prepareUser: SocialAuthOptions['hooks']['prepareUser']): SocialAuthOptions {
  return {
    ...CONFIG,
    providers: { google: CREDENTIALS, twitter: CREDENTIALS },
    hooks: {
      prepareUser,
      onUserCreated: async () => null,
      reviewLink: async () => null,
      onAccountLinked: async () => {},
      reviewSession: async () => ({ kind: 'allow' }),
    },
  };
}

describe('socialBetterAuthOptions', () => {
  const options = socialBetterAuthOptions(socialOptions(async () => ({ username: 'player1' })));

  it('requests no offline access from X', async () => {
    const { twitter: twitterOptions } = options.socialProviders;
    expect(twitterOptions).toBeDefined();
    if (!twitterOptions) {
      return;
    }
    const url = await twitter(twitterOptions).createAuthorizationURL({
      state: 'state',
      codeVerifier: 'verifier',
      redirectURI: `${CONFIG.baseURL}/api/auth/callback/twitter`,
    });
    const scopes = (url.searchParams.get('scope') ?? '').split(/[ ,]/);
    expect(scopes.sort()).toEqual(['tweet.read', 'users.email', 'users.read']);
  });

  it('never rewrites a player from the provider profile after sign-up', () => {
    expect(options.socialProviders.google?.overrideUserInfoOnSignIn).toBe(false);
    expect(options.socialProviders.twitter?.overrideUserInfoOnSignIn).toBe(false);
    expect(options.account.accountLinking.updateUserInfoOnLink).toBe(false);
  });

  it('hands the new user a generated username, the default avatar and nothing from the provider', async () => {
    const received: unknown[] = [];
    const hooked = socialBetterAuthOptions(
      socialOptions(async (args) => {
        received.push(args);
        return { username: 'player12345678' };
      }),
    );
    const providerUser = {
      emailVerified: true,
      email: 'jane.doe@x.test',
      name: 'Jane Doe',
      image: 'https://lh3.googleusercontent.com/a/photo',
    };
    const created = await runWithRequestState(new WeakMap(), () =>
      hooked.beforeUserCreate(providerUser, { path: SOCIAL_CALLBACK_PATH }),
    );
    expect(created).toEqual({ username: 'player12345678', name: 'player12345678', image: null });
    expect(received).toEqual([{ serverContext: undefined }]);
  });

  it('leaves an email sign-up untouched', async () => {
    const created = await options.beforeUserCreate({ emailVerified: false }, { path: '/sign-up' });
    expect(created).toBeNull();
  });

  it('refuses a social sign-up with an unverified provider email', async () => {
    await expect(
      options.beforeUserCreate({ emailVerified: false }, { path: SOCIAL_CALLBACK_PATH }),
    ).rejects.toMatchObject({ body: { code: 'provider_email_unverified' } });
  });
});
