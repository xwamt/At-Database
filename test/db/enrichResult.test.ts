import { describe, expect, it } from 'vitest';
import { enrichQueryResult } from '../../src/db/enrichResult';

describe('enrichQueryResult', () => {
  it('maps column types from metadata by name', () => {
    const result = enrichQueryResult(
      {
        columns: [{ name: 'id', dataType: '23' }, { name: 'name', dataType: '25' }],
        rows: [{ id: 1, name: 'a' }],
        rowCount: 1,
        truncated: false
      },
      [
        { name: 'id', dataType: 'integer' },
        { name: 'name', dataType: 'varchar' }
      ]
    );

    expect(result.columns).toEqual([
      { name: 'id', dataType: 'integer' },
      { name: 'name', dataType: 'varchar' }
    ]);
  });
});
