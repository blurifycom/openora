import * as z from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { bootSlots } from '../index.js';

const slots = bootSlots();
const LogLine = z.object({
  level: z.number(),
  msg: z.string(),
  serviceName: z.string().optional(),
});

afterEach(() => {
  vi.restoreAllMocks();
  return slots.closeAll();
});

describe('booting without a selected service', () => {
  it('logs one info line that no service is selected, with the service name', async () => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    const plugins = await loadExtensions();
    await slots.boot(
      {
        LOG_LEVEL: 'info',
        SERVICE_NAME: 'billing-api',
        MONEY_SERVICE_URL: undefined,
        CHAT_SERVICE_URL: undefined,
      },
      { plugins },
    );
    const selected = lines
      .flatMap((chunk) => chunk.split('\n'))
      .filter((line) => line.includes('no service selected'))
      .map((line) => LogLine.parse(JSON.parse(line)));
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ level: 30, serviceName: 'billing-api' });
  }, 120_000);
});
