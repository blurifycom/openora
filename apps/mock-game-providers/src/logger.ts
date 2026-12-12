export type LogLevel = 'info' | 'warn' | 'error';

export type LogFields = Readonly<Record<string, string | number | boolean>>;

export type Logger = {
  readonly info: (event: string, fields?: LogFields) => void;
  readonly warn: (event: string, fields?: LogFields) => void;
  readonly error: (event: string, fields?: LogFields) => void;
};

export const createLogger = (sink: (line: string) => void): Logger => {
  const write = (level: LogLevel, event: string, fields: LogFields): void => {
    sink(JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }));
  };
  return {
    info: (event, fields) => write('info', event, fields ?? {}),
    warn: (event, fields) => write('warn', event, fields ?? {}),
    error: (event, fields) => write('error', event, fields ?? {}),
  };
};

export const stdoutLogger = createLogger((line) => {
  process.stdout.write(`${line}\n`);
});

export const silentLogger = createLogger(() => undefined);
