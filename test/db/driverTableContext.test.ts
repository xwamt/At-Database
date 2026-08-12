import { describe, expect, it } from 'vitest';
import { resolveTableSchema } from '../../src/db/driverTableContext';

describe('resolveTableSchema', () => {
  it('uses public schema for postgresql', () => {
    expect(resolveTableSchema('postgresql', 'app')).toBe('public');
  });

  it('uses database name as schema for mysql', () => {
    expect(resolveTableSchema('mysql', 'cl_intimfy')).toBe('cl_intimfy');
  });
});
