import { Pool } from 'pg';
import { ADMIN_URL } from './config.ts';

async function onAdmin(statement: string): Promise<void> {
  const admin = new Pool({ connectionString: ADMIN_URL, max: 1 });
  try {
    await admin.query(statement);
  } finally {
    await admin.end();
  }
}

const uniqueName = (kind: string) => `openora_stress_${kind}_${Date.now()}`;

export async function createTemplate(): Promise<string> {
  const name = uniqueName('template');
  await onAdmin(`create database ${name}`);
  return name;
}

export async function cloneTemplate(template: string): Promise<string> {
  const name = uniqueName('run');
  await onAdmin(`create database ${name} template ${template} strategy file_copy`);
  await onAdmin('checkpoint');
  return name;
}
