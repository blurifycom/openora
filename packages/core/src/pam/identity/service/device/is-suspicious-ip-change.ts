export type IpChangePolicy = 'off' | 'country' | 'any';

export function isSuspiciousIpChange({
  policy,
  sessionIp,
  requestIp,
  sessionCountry,
  requestCountry,
}: {
  policy: IpChangePolicy;
  sessionIp: string | null;
  requestIp: string | null;
  sessionCountry?: string | null;
  requestCountry?: string | null;
}): boolean {
  if (policy === 'off' || !sessionIp || !requestIp || sessionIp === requestIp) {
    return false;
  }
  if (policy === 'any') {
    return true;
  }
  if (!sessionCountry || !requestCountry) {
    return false;
  }
  return sessionCountry.toUpperCase() !== requestCountry.toUpperCase();
}
