import { describe, expect, it } from 'vitest';
import { ensureSelectLimit } from '../../src/db/queryGuard';

describe('ensureSelectLimit', () => {
  it('appends LIMIT when missing', () => {
    expect(ensureSelectLimit('SELECT * FROM users')).toBe('SELECT * FROM users LIMIT 1000');
  });

  it('keeps existing LIMIT', () => {
    expect(ensureSelectLimit('SELECT * FROM users LIMIT 10')).toBe('SELECT * FROM users LIMIT 10');
  });
});
