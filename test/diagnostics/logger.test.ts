import { describe, expect, it, vi } from 'vitest';
import { createLogger, createNoopLogger, formatLogEntry } from '../../src/diagnostics/logger';

describe('formatLogEntry', () => {
  it('renders level and message when there is no cause', () => {
    expect(formatLogEntry('INFO', 'tunnel opened')).toBe('[INFO] tunnel opened');
  });

  it('appends the message of an Error cause', () => {
    expect(formatLogEntry('WARN', 'dispose failed', new Error('socket hang up'))).toBe(
      '[WARN] dispose failed — socket hang up'
    );
  });

  it('stringifies a non-Error cause', () => {
    expect(formatLogEntry('ERROR', 'boom', 42)).toBe('[ERROR] boom — 42');
  });
});

describe('createLogger', () => {
  it('writes formatted lines to the sink', () => {
    const sink = vi.fn();
    createLogger(sink).warn('dispose failed', new Error('closed'));
    expect(sink).toHaveBeenCalledWith('[WARN] dispose failed — closed');
  });
});

describe('createNoopLogger', () => {
  it('accepts every level without throwing', () => {
    const logger = createNoopLogger();
    expect(() => {
      logger.info('a');
      logger.warn('b', new Error('c'));
      logger.error('d', 'e');
    }).not.toThrow();
  });
});
