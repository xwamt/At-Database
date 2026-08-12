import { describe, expect, it } from 'vitest';
import { extractPrimaryKeyColumns, isBinaryDataType, resolveTableEditability } from '../../src/db/tableMeta';
import type { TableStructure } from '../../src/db/types';

const structure: TableStructure = {
  columns: [
    { name: 'id', dataType: 'int', nullable: false },
    { name: 'org_id', dataType: 'int', nullable: false },
    { name: 'name', dataType: 'varchar', nullable: true },
    { name: 'avatar', dataType: 'bytea', nullable: true }
  ],
  indexes: [
    { name: 'PRIMARY', columns: ['id', 'org_id'], unique: true },
    { name: 'idx_name', columns: ['name'], unique: false }
  ],
  foreignKeys: [],
  primaryKeyColumns: []
};

describe('extractPrimaryKeyColumns', () => {
  it('returns PRIMARY index columns in order', () => {
    expect(extractPrimaryKeyColumns(structure)).toEqual(['id', 'org_id']);
  });

  it('returns PostgreSQL primary key index by primary flag', () => {
    const pgStructure: TableStructure = {
      ...structure,
      indexes: [
        { name: 'users_email_key', columns: ['email'], unique: true },
        { name: 'users_pkey', columns: ['id'], unique: true, primary: true }
      ],
      primaryKeyColumns: []
    };
    expect(extractPrimaryKeyColumns(pgStructure)).toEqual(['id']);
  });

  it('prefers primaryKeyColumns from information_schema', () => {
    const pgStructure: TableStructure = {
      ...structure,
      indexes: [],
      primaryKeyColumns: ['id', 'org_id']
    };
    expect(extractPrimaryKeyColumns(pgStructure)).toEqual(['id', 'org_id']);
  });
});

describe('isBinaryDataType', () => {
  it('detects binary types', () => {
    expect(isBinaryDataType('bytea')).toBe(true);
    expect(isBinaryDataType('blob')).toBe(true);
    expect(isBinaryDataType('varchar')).toBe(false);
  });
});

describe('resolveTableEditability', () => {
  it('requires primary key and non-view', () => {
    expect(resolveTableEditability({ structure, isView: false })).toEqual({
      editable: true,
      primaryKeyColumns: ['id', 'org_id'],
      reason: undefined
    });
    expect(resolveTableEditability({ structure, isView: true }).editable).toBe(false);
    expect(
      resolveTableEditability({
        structure: { ...structure, indexes: [] },
        isView: false
      }).editable
    ).toBe(false);
  });
});
