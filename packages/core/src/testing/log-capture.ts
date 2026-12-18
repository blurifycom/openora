export const capturedLogLines: string[] = [];

export const capturedLogs = (): Record<string, unknown>[] =>
  capturedLogLines.map((line): Record<string, unknown> => JSON.parse(line));

export const capturingPino = (actual: typeof import('pino')): Record<string, unknown> => {
  const capture = { write: (line: string) => void capturedLogLines.push(line) };
  return {
    ...actual,
    pino: Object.assign(
      (options: Parameters<typeof actual.pino>[0]) => actual.pino(options, capture),
      actual.pino,
    ),
  };
};
