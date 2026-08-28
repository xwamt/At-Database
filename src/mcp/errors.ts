export type McpErrorCode =
  | 'UNKNOWN_TOOL'
  | 'INVALID_ARGUMENT'
  | 'CONNECTION_NOT_FOUND'
  | 'UNSUPPORTED_DRIVER'
  | 'READ_ONLY_REJECTED'
  | 'TIMEOUT'
  | 'EXECUTION_ERROR';

export class McpToolError extends Error {
  constructor(
    readonly code: McpErrorCode,
    message: string,
    readonly hint?: string
  ) {
    super(message);
    this.name = 'McpToolError';
  }
}

export interface McpErrorPayload {
  code: McpErrorCode;
  message: string;
  hint?: string;
}

export function toErrorPayload(err: unknown): McpErrorPayload {
  if (err instanceof McpToolError) {
    return { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  }
  return { code: 'EXECUTION_ERROR', message: err instanceof Error ? err.message : String(err) };
}
