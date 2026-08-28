import { describe, expect, it } from 'vitest';
import { McpToolError, toErrorPayload } from '../../src/mcp/errors';

describe('McpToolError', () => {
  it('carries code, message, and optional hint', () => {
    const err = new McpToolError('CONNECTION_NOT_FOUND', 'Connection not found: x', 'Call db_list_connections.');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('McpToolError');
    expect(err.code).toBe('CONNECTION_NOT_FOUND');
    expect(err.message).toBe('Connection not found: x');
    expect(err.hint).toBe('Call db_list_connections.');
  });
});

describe('toErrorPayload', () => {
  it('serializes McpToolError into { code, message, hint }', () => {
    const payload = toErrorPayload(new McpToolError('READ_ONLY_REJECTED', 'Nope', 'Use db_query.'));
    expect(payload).toEqual({ code: 'READ_ONLY_REJECTED', message: 'Nope', hint: 'Use db_query.' });
  });

  it('omits hint when the error has none', () => {
    const payload = toErrorPayload(new McpToolError('INVALID_ARGUMENT', 'Bad input'));
    expect(payload).toEqual({ code: 'INVALID_ARGUMENT', message: 'Bad input' });
    expect('hint' in payload).toBe(false);
  });

  it('maps plain errors to EXECUTION_ERROR', () => {
    expect(toErrorPayload(new Error('boom'))).toEqual({ code: 'EXECUTION_ERROR', message: 'boom' });
  });

  it('stringifies non-Error throwables', () => {
    expect(toErrorPayload('oops')).toEqual({ code: 'EXECUTION_ERROR', message: 'oops' });
  });
});
