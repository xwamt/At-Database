import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSchemaDiffStore } from '../../webview/stores/schemaDiff';

describe('schemaDiff store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('initializes store state', () => {
    const store = useSchemaDiffStore();
    store.initialize({
      panelId: 'p-diff',
      sourceDb: 'staging',
      targetDb: 'prod',
      driver: 'postgresql'
    });

    expect(store.panelId).toBe('p-diff');
    expect(store.sourceDb).toBe('staging');
    expect(store.targetDb).toBe('prod');
    expect(store.driver).toBe('postgresql');
    expect(store.result).toBeNull();
    expect(store.selectedTable).toBe('');
  });

  it('sets diff result and defaults selectedTable', () => {
    const store = useSchemaDiffStore();
    store.initialize({
      panelId: 'p-diff',
      sourceDb: 'dev',
      targetDb: 'test',
      driver: 'mysql'
    });

    store.setDiffResult({
      sourceDatabase: 'dev',
      targetDatabase: 'test',
      driver: 'mysql',
      tables: [
        {
          tableName: 'users',
          type: 'modified',
          columns: [],
          indexes: [],
          foreignKeys: [],
          migrationSql: []
        }
      ],
      migrationSql: '-- Migration'
    });

    expect(store.result).not.toBeNull();
    expect(store.selectedTable).toBe('users');
    expect(store.loading).toBe(false);
  });

  it('keeps the source/target schemas from a postgresql diff result', () => {
    const store = useSchemaDiffStore();
    store.setDiffResult({
      sourceDatabase: 'dev',
      targetDatabase: 'test',
      driver: 'postgresql',
      sourceSchema: 'sales',
      targetSchema: 'archive',
      tables: [],
      migrationSql: ''
    });

    expect(store.result?.sourceSchema).toBe('sales');
    expect(store.result?.targetSchema).toBe('archive');
  });

  it('handles error state', () => {
    const store = useSchemaDiffStore();
    store.setError('Failed to connect to database');
    expect(store.error).toBe('Failed to connect to database');
    expect(store.loading).toBe(false);
  });
});
