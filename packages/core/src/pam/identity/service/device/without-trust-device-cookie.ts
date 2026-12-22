export function withoutTrustDeviceCookie(headers: Headers): Headers {
  const cookieHeader = headers.get('cookie');
  if (!cookieHeader) {
    return headers;
  }
  const kept = cookieHeader
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => {
      const [name = ''] = pair.split('=');
      return !name.endsWith('.trust_device');
    });
  const next = new Headers(headers);
  if (kept.length === 0) {
    next.delete('cookie');
  } else {
    next.set('cookie', kept.join('; '));
  }
  return next;
}
