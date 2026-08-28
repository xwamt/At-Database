import { describe, expect, it } from 'vitest';
import { shouldAcceptResponse } from '../../webview/lib/dbx/staleResponse';
import { pickSqlToRun } from '../../webview/lib/dbx/pickSqlToRun';

describe('shouldAcceptResponse', () => {
  it('accepts a response matching the latest request id', () => {
    expect(shouldAcceptResponse('7', '7')).toBe(true);
  });

  it('drops a response with a stale request id', () => {
    expect(shouldAcceptResponse('8', '7')).toBe(false);
  });

  it('accepts responses without a request id for backwards compatibility', () => {
    expect(shouldAcceptResponse('8', undefined)).toBe(true);
    expect(shouldAcceptResponse(null, undefined)).toBe(true);
  });

  it('drops responses when no request is outstanding', () => {
    expect(shouldAcceptResponse(null, '3')).toBe(false);
  });
});

describe('pickSqlToRun', () => {
  it('returns the full text for an empty selection', () => {
    expect(pickSqlToRun('SELECT 1; SELECT 2', '')).toBe('SELECT 1; SELECT 2');
  });

  it('returns the full text for a whitespace-only selection', () => {
    expect(pickSqlToRun('SELECT 1', '  \n\t ')).toBe('SELECT 1');
  });

  it('returns the selection when it has content', () => {
    expect(pickSqlToRun('SELECT 1; SELECT 2', 'SELECT 2')).toBe('SELECT 2');
  });
});
