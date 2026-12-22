export type DeviceDescription = {
  label: string;
  browser: string | null;
  os: string | null;
};

const UNKNOWN_DEVICE_LABEL = 'Unknown device';

const BROWSER_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/edg[ea]?\//i, 'Edge'],
  [/opr\/|opera/i, 'Opera'],
  [/chrome\/|crios\//i, 'Chrome'],
  [/firefox\/|fxios\//i, 'Firefox'],
  [/safari\//i, 'Safari'],
];

const OS_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/windows nt/i, 'Windows'],
  [/iphone|ipad|ipod/i, 'iOS'],
  [/mac os x|macintosh/i, 'macOS'],
  [/android/i, 'Android'],
  [/linux/i, 'Linux'],
];

function matchFirst(
  userAgent: string,
  patterns: ReadonlyArray<readonly [RegExp, string]>,
): string | null {
  return patterns.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
}

export function describeDevice(userAgent: string | null | undefined): DeviceDescription {
  if (!userAgent) {
    return { label: UNKNOWN_DEVICE_LABEL, browser: null, os: null };
  }
  const browser = matchFirst(userAgent, BROWSER_PATTERNS);
  const os = matchFirst(userAgent, OS_PATTERNS);
  if (!browser && !os) {
    return { label: UNKNOWN_DEVICE_LABEL, browser: null, os: null };
  }
  const label = [browser, os].filter((part) => part !== null).join(' on ');
  return { label, browser, os };
}
