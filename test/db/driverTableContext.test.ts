import { describe, expect, it } from 'vitest';
import { resolveTableSchema } from '../../src/db/driverTableContext';

describe('resolveTableSchema', () => {
  it('defaults to the public schema for postgresql', () => {
    expect(resolveTableSchema('postgresql', 'app')).toBe('public');
  });

  it('prefers an explicit schema for postgresql', () => {
    expect(resolveTableSchema('postgresql', 'app', 'sales')).toBe('sales');
  });

  it('uses database name as schema for mysql', () => {
    expect(resolveTableSchema('mysql', 'cl_intimfy')).toBe('cl_intimfy');
  });

  it('ignores an explicit schema for mysql', () => {
    expect(resolveTableSchema('mysql', 'cl_intimfy', 'sales')).toBe('cl_intimfy');
  });
});
