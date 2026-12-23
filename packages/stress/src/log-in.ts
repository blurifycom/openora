import { ADMIN, BASE_URL, PLAYER_PASSWORD } from './config.ts';
import type { SignedIn } from './players-file.ts';

const ADMIN_IP = '198.51.100.1';

export async function logIn(email: string, ip: string): Promise<SignedIn> {
  const response = await fetch(`${BASE_URL}/identity/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip, origin: BASE_URL },
    body: JSON.stringify({ email, password: PLAYER_PASSWORD }),
  });
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0];
  if (!response.ok || !cookie) {
    throw new Error(`login of ${email} failed: ${response.status} ${await response.text()}`);
  }
  return { cookie, ip };
}

export const logInAdmin = (): Promise<SignedIn> => logIn(ADMIN.email, ADMIN_IP);
