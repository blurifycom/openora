import {
  asAdmin,
  bootE2e,
  closeE2e,
  type BootE2eOptions,
  type E2e,
  type TestClient,
} from '../../index.js';

export type AdminE2e = E2e & { admin: TestClient };

export async function bootAdminE2e(options: BootE2eOptions = {}): Promise<AdminE2e> {
  const e2e = await bootE2e(options);
  try {
    return { ...e2e, admin: await asAdmin(e2e.app.app) };
  } catch (err) {
    await closeE2e(e2e);
    throw err;
  }
}
