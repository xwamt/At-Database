export interface SslConfigInput {
  ssl: boolean;
  sslAllowInvalidCert?: boolean;
}

/**
 * Resolves the TLS options handed to `pg` and `mysql2`.
 * Certificate verification is only skipped when the user explicitly opted in.
 */
export function resolveSslOptions(
  config: SslConfigInput
): { rejectUnauthorized: boolean } | undefined {
  if (!config.ssl) {
    return undefined;
  }
  return { rejectUnauthorized: config.sslAllowInvalidCert !== true };
}
