import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { bootStressApp } from './app.ts';

const NANOS_PER_MS = 1e6;
const MICROS_PER_SECOND = 1e6;

export type ServerStats = {
  eventLoopDelayMs: { p50: number; p99: number; max: number };
  eventLoopUtilization: number;
  cpuSeconds: number;
  heapMb: number;
};

const url = process.env['DATABASE_URL'];
if (!url) {
  throw new Error('DATABASE_URL is required');
}

const app = await bootStressApp(url);
await app.listen();

const delay = monitorEventLoopDelay({ resolution: 10 });
const started = { elu: performance.eventLoopUtilization(), cpu: process.cpuUsage() };
const toMs = (nanos: number) => Math.round((nanos / NANOS_PER_MS) * 10) / 10;

function readStats(): ServerStats {
  const cpu = process.cpuUsage(started.cpu);
  return {
    eventLoopDelayMs: {
      p50: toMs(delay.percentile(50)),
      p99: toMs(delay.percentile(99)),
      max: toMs(delay.max),
    },
    eventLoopUtilization: performance.eventLoopUtilization(started.elu).utilization,
    cpuSeconds: (cpu.user + cpu.system) / MICROS_PER_SECOND,
    heapMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
  };
}

const HANDLERS: Record<string, () => void> = {
  measure: () => {
    Object.assign(started, { elu: performance.eventLoopUtilization(), cpu: process.cpuUsage() });
    delay.reset();
    delay.enable();
  },
  stats: () => process.send?.({ kind: 'stats', stats: readStats() }),
  stop: () => {
    void app.close().finally(() => process.exit(0));
  },
};

process.on('message', (message) => HANDLERS[String(message)]?.());
process.on('disconnect', () => process.exit(1));
process.send?.({ kind: 'ready' });
