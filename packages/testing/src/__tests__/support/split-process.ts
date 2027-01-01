import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { E2e } from '../../index.js';

export type ServiceLogin = { role: string; url: string };

export async function createServiceLogin(
  owner: Pool,
  databaseUrl: string,
  service: string,
): Promise<ServiceLogin> {
  const role = `${service}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const password = randomUUID();
  const url = new URL(databaseUrl);
  const database = url.pathname.slice(1);
  url.username = role;
  url.password = password;
  await owner.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
  await owner.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
  await owner.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
  await owner.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${role}"`,
  );
  await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${role}"`);
  return { role, url: url.toString() };
}

export async function dropServiceLogin(owner: Pool, role: string): Promise<void> {
  await owner.query(`DROP OWNED BY "${role}"`);
  await owner.query(`DROP ROLE "${role}"`);
}

export async function signInCookie({ app }: E2e, email: string, password: string): Promise<string> {
  const res = await app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) {
    throw new Error(`login failed (${res.status}): ${await res.text()}`);
  }
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) {
    throw new Error('login set no session cookie');
  }
  return cookie;
}
