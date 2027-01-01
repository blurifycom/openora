import type { RouterContract, RouterContractClient } from '@orpc/contract';
import type { JsonifiedClient } from '@orpc/openapi';
import {
  COMMON_ERROR_STATUSES,
  ORPCError,
  ResponseError,
  createORPCClient,
  createORPCErrorFromJson,
  isORPCErrorJson,
} from '@orpc/client';
import { OpenAPILink, type OpenAPILinkOptions } from '@orpc/openapi/fetch';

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

type ErrorBodyDecoder = NonNullable<
  OpenAPILinkOptions<Record<never, never>>['errorResponseBodyDecoder']
>;

const codeOfStatus = (status: number): string =>
  Object.entries(COMMON_ERROR_STATUSES).find(([, common]) => common === status)?.[0] ??
  'MALFORMED_ORPC_ERROR_RESPONSE';

const withoutStatus = (body: unknown): unknown => {
  if (typeof body !== 'object' || body === null || !('status' in body)) {
    return body;
  }
  const { status: _status, ...rest } = body;
  return rest;
};

const decodeErrorBody: ErrorBodyDecoder = (body, { status, headers }) => {
  const response = { status, headers, body };
  const cause = new ResponseError({ response });
  const json = withoutStatus(body);
  return isORPCErrorJson(json)
    ? createORPCErrorFromJson(json, { cause })
    : new ORPCError(codeOfStatus(status), { data: response, cause });
};

export function createClient<TContract extends RouterContract>(
  contract: TContract,
  options: CreateClientOptions,
): OssClient<TContract> {
  const send = options.fetch ?? defaultFetch;
  const link = new OpenAPILink(contract, {
    origin: options.baseUrl,
    fetch: (url, init) => send(url, { ...init, redirect: 'manual' }),
    errorResponseBodyDecoder: decodeErrorBody,
    ...(options.headers ? { headers: options.headers } : {}),
  });

  return createORPCClient(link) as OssClient<TContract>;
}
