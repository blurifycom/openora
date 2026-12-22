export function forwardCookies(authResponse: globalThis.Response, resHeaders: Headers): void {
  const cookies = authResponse.headers.getSetCookie?.() ?? [];
  for (const cookie of cookies) {
    resHeaders.append('set-cookie', cookie);
  }
}
