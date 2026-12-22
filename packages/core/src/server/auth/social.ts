import { runWithRequestState } from '@better-auth/core/context';
import { isProduction } from '@better-auth/core/env';
import type { Auth as BetterAuthType } from 'better-auth';
import {
  APIError,
  addOAuthServerContext,
  createAuthMiddleware,
  getOAuthState,
} from 'better-auth/api';
import { deleteSessionCookie } from 'better-auth/cookies';
import { generateRandomString } from 'better-auth/crypto';
import {
  SOCIAL_PROVIDERS,
  SOCIAL_SIGN_IN_ERRORS,
  SocialProviderSchema,
  TwoFactorDeliveryMethodSchema,
  type SocialProvider,
  type SocialSignInError,
  type TwoFactorDeliveryMethod,
} from '@openora/core/contracts';

export const SOCIAL_CALLBACK_PATH = '/callback/:id';

const TWO_FACTOR_CHALLENGE_MAX_AGE_SEC = 600;

const TWITTER_SCOPES = ['users.read', 'tweet.read', 'users.email'] as const;

const PROVIDER_ENV = {
  google: { clientId: 'GOOGLE_CLIENT_ID', clientSecret: 'GOOGLE_CLIENT_SECRET' },
  twitter: { clientId: 'X_CLIENT_ID', clientSecret: 'X_CLIENT_SECRET' },
} as const satisfies Record<SocialProvider, { clientId: string; clientSecret: string }>;

export type SocialProviderCredentials = { clientId: string; clientSecret: string };

export type SocialAuthConfig = {
  baseURL: string;
  trustedOrigins: readonly string[];
  providers: Partial<Record<SocialProvider, SocialProviderCredentials>>;
};

export type SocialServerContext = Record<string, unknown> | undefined;

export type SocialSessionVerdict =
  | { kind: 'allow' }
  | { kind: 'two_factor'; twoFactorMethod: TwoFactorDeliveryMethod }
  | { kind: 'refuse'; error: SocialSignInError };

export type SocialSignInHooks = {
  prepareUser: (args: {
    serverContext: SocialServerContext;
  }) => Promise<{ username: string } | { refused: SocialSignInError }>;
  onUserCreated: (args: {
    userId: string;
    serverContext: SocialServerContext;
  }) => Promise<SocialSignInError | null>;
  reviewLink: (args: { userId: string }) => Promise<SocialSignInError | null>;
  onAccountLinked: (args: { userId: string; provider: SocialProvider }) => Promise<void>;
  reviewSession: (args: {
    userId: string;
    sessionToken: string;
    provider: string;
    serverContext: SocialServerContext;
  }) => Promise<SocialSessionVerdict>;
};

export type SocialAuthOptions = SocialAuthConfig & { hooks: SocialSignInHooks };

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function resolveSocialAuthConfig(
  env: Record<string, string | undefined> = process.env,
): SocialAuthConfig | undefined {
  const providers: SocialAuthConfig['providers'] = Object.fromEntries(
    SOCIAL_PROVIDERS.flatMap((provider) => {
      const clientId = nonEmpty(env[PROVIDER_ENV[provider].clientId]);
      const clientSecret = nonEmpty(env[PROVIDER_ENV[provider].clientSecret]);
      return clientId && clientSecret ? [[provider, { clientId, clientSecret }] as const] : [];
    }),
  );
  if (Object.keys(providers).length === 0) {
    return undefined;
  }
  const baseURL = nonEmpty(env['AUTH_BASE_URL']);
  if (!baseURL) {
    throw new Error(
      'Social sign-in credentials are set but AUTH_BASE_URL is not. Set AUTH_BASE_URL to the public origin of this API (the provider redirect URI is <AUTH_BASE_URL>/api/auth/callback/<provider>).',
    );
  }
  const trustedOrigins = (env['CORS_ORIGINS'] ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== '*');
  if (trustedOrigins.length === 0) {
    throw new Error(
      'Social sign-in credentials are set but CORS_ORIGINS is empty. List the web origins a sign-in may return to in CORS_ORIGINS.',
    );
  }
  return { baseURL, trustedOrigins, providers };
}

export function enabledSocialProviders(config: SocialAuthConfig | undefined): SocialProvider[] {
  return SOCIAL_PROVIDERS.filter((provider) => config?.providers[provider] !== undefined);
}

function isSocialCallback(context: { path?: string } | null | undefined): boolean {
  return context?.path === SOCIAL_CALLBACK_PATH;
}

async function currentServerContext(): Promise<SocialServerContext> {
  return (await getOAuthState())?.serverContext;
}

function refusal(error: SocialSignInError): APIError {
  return new APIError('FORBIDDEN', { code: error, message: error });
}

function withQuery(url: string, params: Record<string, string>): string {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }
  return target.toString();
}

export function socialBetterAuthOptions(social: SocialAuthOptions) {
  const { google, twitter } = social.providers;
  return {
    baseURL: social.baseURL,
    trustedOrigins: [...social.trustedOrigins],
    useSecureCookies: isProduction,
    socialProviders: {
      ...(google
        ? {
            google: {
              clientId: google.clientId,
              clientSecret: google.clientSecret,
              overrideUserInfoOnSignIn: false,
            },
          }
        : {}),
      ...(twitter
        ? {
            twitter: {
              clientId: twitter.clientId,
              clientSecret: twitter.clientSecret,
              disableDefaultScope: true,
              scope: [...TWITTER_SCOPES],
              overrideUserInfoOnSignIn: false,
              mapProfileToUser: (profile: { data: { email?: string } }) =>
                profile.data.email ? {} : { email: undefined },
            },
          }
        : {}),
    },
    account: {
      accountLinking: { enabled: true, trustedProviders: [], updateUserInfoOnLink: false },
    },
    validateUserInfo: async ({
      user,
      source,
    }: {
      user: { id?: unknown };
      source: { action: string };
    }): Promise<{ error: SocialSignInError } | undefined> => {
      if (source.action !== 'link-account' || typeof user.id !== 'string') {
        return undefined;
      }
      const refused = await social.hooks.reviewLink({ userId: user.id });
      return refused ? { error: refused } : undefined;
    },
    afterAccountCreate: async (
      created: { userId: string; providerId: string },
      context: { path?: string } | null | undefined,
    ): Promise<void> => {
      const provider = SocialProviderSchema.safeParse(created.providerId);
      if (!isSocialCallback(context) || !provider.success) {
        return;
      }
      await social.hooks.onAccountLinked({ userId: created.userId, provider: provider.data });
    },
    beforeUserCreate: async (
      user: { emailVerified?: boolean },
      context: { path?: string } | null | undefined,
    ): Promise<{ username: string; name: string; image: null } | null> => {
      if (!isSocialCallback(context)) {
        return null;
      }
      if (user.emailVerified !== true) {
        throw refusal('provider_email_unverified');
      }
      const prepared = await social.hooks.prepareUser({
        serverContext: await currentServerContext(),
      });
      if ('refused' in prepared) {
        throw refusal(prepared.refused);
      }
      return { username: prepared.username, name: prepared.username, image: null };
    },
    afterUserCreate: async (
      user: { id: string },
      context: { path?: string } | null | undefined,
    ): Promise<void> => {
      if (!isSocialCallback(context)) {
        return;
      }
      const refused = await social.hooks.onUserCreated({
        userId: user.id,
        serverContext: await currentServerContext(),
      });
      if (refused) {
        throw refusal(refused);
      }
    },
    callbackHook: createAuthMiddleware(async (ctx) => {
      const created = ctx.context.newSession;
      if (!isSocialCallback(ctx) || !created) {
        return;
      }
      const state = await getOAuthState();
      const verdict = await social.hooks
        .reviewSession({
          userId: created.user.id,
          sessionToken: created.session.token,
          provider: String(ctx.params?.['id'] ?? ''),
          serverContext: state?.serverContext,
        })
        .catch((err: unknown): SocialSessionVerdict => {
          ctx.context.logger.error('social sign-in review failed', err);
          return { kind: 'refuse', error: 'unknown' };
        });
      if (verdict.kind === 'allow') {
        return;
      }
      deleteSessionCookie(ctx, true);
      await ctx.context.internalAdapter.deleteSession(created.session.token);
      ctx.context.setNewSession(null);
      if (verdict.kind === 'two_factor') {
        const challengeCookie = ctx.context.createAuthCookie('two_factor', {
          maxAge: TWO_FACTOR_CHALLENGE_MAX_AGE_SEC,
        });
        const identifier = `2fa-${generateRandomString(20)}`;
        const expiresAt = new Date(Date.now() + TWO_FACTOR_CHALLENGE_MAX_AGE_SEC * 1000);
        await ctx.context.internalAdapter.createVerificationValue({
          value: created.user.id,
          identifier,
          expiresAt,
        });
        await ctx.context.internalAdapter.createVerificationValue({
          value: '0',
          identifier: `2fa-attempts-${identifier}`,
          expiresAt,
        });
        await ctx.setSignedCookie(
          challengeCookie.name,
          identifier,
          ctx.context.secret,
          challengeCookie.attributes,
        );
      }
      const error = verdict.kind === 'two_factor' ? 'two_factor_required' : verdict.error;
      const errorURL = state?.errorURL ?? `${ctx.context.baseURL}/error`;
      throw ctx.redirect(
        withQuery(errorURL, {
          error,
          ...(verdict.kind === 'two_factor' ? { twoFactorMethod: verdict.twoFactorMethod } : {}),
        }),
      );
    }),
  };
}

const BETTER_AUTH_ERROR_ALIASES = {
  account_not_linked: 'account_not_linked',
  unable_to_link_account: 'account_not_linked',
  signup_disabled: 'registration_unavailable',
} as const satisfies Record<string, SocialSignInError>;

function isSocialSignInError(code: string): code is SocialSignInError {
  return SOCIAL_SIGN_IN_ERRORS.some((known) => known === code);
}

export function toSocialSignInError(code: string): SocialSignInError {
  if (isSocialSignInError(code)) {
    return code;
  }
  return (
    Object.entries(BETTER_AUTH_ERROR_ALIASES).find(([alias]) => alias === code)?.[1] ?? 'unknown'
  );
}

const REDIRECT_KEYS_SET_BY_CODE: ReadonlySet<string> = new Set([
  'error',
  'error_description',
  'email',
  'twoFactorMethod',
]);

export function normalizeSocialRedirect(
  location: string,
  config: Pick<SocialAuthConfig, 'baseURL' | 'trustedOrigins'>,
): string {
  const target = new URL(location);
  const error = target.searchParams.get('error');
  if (error === null) {
    return target.toString();
  }
  const code = toSocialSignInError(error);
  const apiOrigin = new URL(config.baseURL).origin;
  const [fallbackOrigin] = config.trustedOrigins;
  const destination =
    target.origin === apiOrigin && target.pathname.endsWith('/error') && fallbackOrigin
      ? new URL(fallbackOrigin)
      : new URL(target.origin + target.pathname);
  for (const [key, value] of target.searchParams) {
    if (!REDIRECT_KEYS_SET_BY_CODE.has(key)) {
      destination.searchParams.set(key, value);
    }
  }
  destination.searchParams.set('error', code);
  const twoFactorMethod = TwoFactorDeliveryMethodSchema.safeParse(
    target.searchParams.get('twoFactorMethod'),
  );
  if (code === 'two_factor_required' && twoFactorMethod.success) {
    destination.searchParams.set('twoFactorMethod', twoFactorMethod.data);
  }
  return destination.toString();
}

export async function isTrustedSocialRedirect(auth: BetterAuthType, url: string) {
  return (await auth.$context).isTrustedOrigin(url, { allowRelativePaths: false });
}

type SocialApi = {
  signInSocial: (opts: {
    body: {
      provider: SocialProvider;
      callbackURL: string;
      errorCallbackURL: string;
      disableRedirect: true;
    };
    headers: Headers;
    asResponse: true;
  }) => Promise<Response>;
  callbackOAuth: (opts: {
    params: { id: string };
    query: Record<string, string>;
    headers: Headers;
    method: 'GET';
    asResponse: true;
  }) => Promise<Response>;
};

export async function startSocialSignIn(
  auth: BetterAuthType,
  args: {
    provider: SocialProvider;
    callbackURL: string;
    errorCallbackURL: string;
    serverContext: Record<string, unknown>;
    headers: Headers;
  },
): Promise<Response> {
  const api = auth.api as unknown as SocialApi;
  return await runWithRequestState(new WeakMap(), async () => {
    await addOAuthServerContext(args.serverContext);
    return api.signInSocial({
      body: {
        provider: args.provider,
        callbackURL: args.callbackURL,
        errorCallbackURL: args.errorCallbackURL,
        disableRedirect: true,
      },
      headers: args.headers,
      asResponse: true,
    });
  });
}

export function completeSocialSignIn(
  auth: BetterAuthType,
  args: { provider: string; query: Record<string, string>; headers: Headers },
): Promise<Response> {
  const api = auth.api as unknown as SocialApi;
  return api.callbackOAuth({
    params: { id: args.provider },
    query: args.query,
    headers: args.headers,
    method: 'GET',
    asResponse: true,
  });
}
