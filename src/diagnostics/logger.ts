export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

export interface Logger {
  info(message: string): void;
  warn(message: string, cause?: unknown): void;
  error(message: string, cause?: unknown): void;
}

export function formatLogEntry(level: LogLevel, message: string, cause?: unknown): string {
  if (cause === undefined) {
    return `[${level}] ${message}`;
  }
  return `[${level}] ${message} — ${describeCause(cause)}`;
}

export function createLogger(sink: (line: string) => void): Logger {
  return {
    info: (message) => sink(formatLogEntry('INFO', message)),
    warn: (message, cause) => sink(formatLogEntry('WARN', message, cause)),
    error: (message, cause) => sink(formatLogEntry('ERROR', message, cause))
  };
}

export function createNoopLogger(): Logger {
  return {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
  };
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
