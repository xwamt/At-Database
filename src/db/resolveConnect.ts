import type { DbConnectOptions } from './DbClient';

export interface ResolvedConnectOptions extends DbConnectOptions {
  resolvedHost: string;
  resolvedPort: number;
}

export function toDriverOptions(resolved: ResolvedConnectOptions): DbConnectOptions {
  return {
    ...resolved,
    config: { ...resolved.config, host: resolved.resolvedHost, port: resolved.resolvedPort }
  };
}
