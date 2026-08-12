import { describe, expect, it } from 'vitest';
import {
  extractMysqlPrimaryKeyColumns,
  extractPgPrimaryKeyFromIndexRows,
  mapPrimaryKeyColumnRows
} from '../../src/db/primaryKeyColumns';

describe('mapPrimaryKeyColumnRows', () => {
  it('maps column_name values in order', () => {
    expect(
      mapPrimaryKeyColumnRows([
        { column_name: 'org_id' },
        { column_name: 'user_id' }
      ])
    ).toEqual(['org_id', 'user_id']);
  });
});

describe('extractMysqlPrimaryKeyColumns', () => {
  it('reads PRIMARY index columns from statistics rows', () => {
    expect(
      extractMysqlPrimaryKeyColumns([
        { index_name: 'PRIMARY', column_name: 'id' },
        { index_name: 'idx_name', column_name: 'name' }
      ])
    ).toEqual(['id']);
  });

  it('supports composite primary keys in order', () => {
    expect(
      extractMysqlPrimaryKeyColumns([
        { index_name: 'PRIMARY', column_name: 'org_id' },
        { index_name: 'PRIMARY', column_name: 'user_id' }
      ])
    ).toEqual(['org_id', 'user_id']);
  });
});

describe('extractPgPrimaryKeyFromIndexRows', () => {
  it('reads columns from primary index row', () => {
    expect(
      extractPgPrimaryKeyFromIndexRows([
        { index_name: 'users_email_key', is_primary: false, column_names: ['email'] },
        { index_name: 'users_pkey', is_primary: true, column_names: ['id'] }
      ])
    ).toEqual(['id']);
  });
});
