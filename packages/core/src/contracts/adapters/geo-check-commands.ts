import { createToken, type Token } from './token.js';

export type GeoCheckDecision = {
  allowed: boolean;
  countryCode: string | null;
  redirectUrl: string | null;
  reason?: string | null;
};

export type GeoCheckCommands = {
  checkAccess(ipAddress: string | null): Promise<GeoCheckDecision>;
  visitorGeoCheck?(ipAddress: string | null): Promise<GeoCheckDecision>;
};

export const GEO_CHECK_COMMANDS: Token<GeoCheckCommands> = createToken('GEO_CHECK_COMMANDS');
