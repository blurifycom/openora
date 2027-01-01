import type { RouterContract, RouterContractClient } from '@orpc/contract';
import type { JsonifiedClient } from '@orpc/openapi';
import { createORPCClient } from '@orpc/client';
import { OpenAPILink } from '@orpc/openapi/fetch';

export type OssClient<TContract extends RouterContract> = JsonifiedClient<
  RouterContractClient<TContract>
>;

export type CreateClientOptions = {
  baseUrl: string;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof globalThis.fetch;
};

const defaultFetch: typeof globalThis.fetch = (url, init) =>
  globalThis.fetch(url, { ...init, credentials: 'include' });

export function createClient<TContract extends RouterContract>(
  contract: TContract,
  options: CreateClientOptions,
): OssClient<TContract> {
  const send = options.fetch ?? defaultFetch;
  const link = new OpenAPILink(contract, {
    origin: options.baseUrl,
    fetch: (url, init) => send(url, { ...init, redirect: 'manual' }),
    ...(options.headers ? { headers: options.headers } : {}),
  });

  return createORPCClient(link) as OssClient<TContract>;
}
