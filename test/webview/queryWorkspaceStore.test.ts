import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useQueryWorkspaceStore } from '../../webview/stores/queryWorkspace';

describe('queryWorkspace store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('initializes with panel id and initial SQL', () => {
    const store = useQueryWorkspaceStore();

    store.initialize({
      panelId: 'panel-init',
      initialSql: 'SELECT now()'
    });

    expect(store.panelId).toBe('panel-init');
    expect(store.sql).toBe('SELECT now()');
  });

  it('tracks running and records query results', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-run', initialSql: 'SELECT 1' });

    store.startRun();
    expect(store.running).toBe(true);

    store.applyQueryResult({
      panelId: 'panel-run',
      result: {
        columns: [{ name: 'n', dataType: 'int4' }],
        rows: [{ n: 1 }],
        rowCount: 1,
        truncated: false
      }
    });

    expect(store.running).toBe(false);
    expect(store.errorMessage).toBe('');
    expect(store.result?.rowCount).toBe(1);
  });

  it('records query errors for active panel', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-err', initialSql: 'SELECT bad' });
    store.startRun();

    store.applyQueryError({
      panelId: 'panel-err',
      message: 'syntax error at or near "bad"'
    });

    expect(store.running).toBe(false);
    expect(store.result).toBeNull();
    expect(store.errorMessage).toContain('syntax error');
  });

  it('tracks query history and avoids duplicate latest entry', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-history', initialSql: 'SELECT 1', history: ['SELECT 0'] });

    store.pushHistory('SELECT 1');
    store.pushHistory('SELECT 1');
    store.pushHistory('SELECT 2');

    expect(store.history).toEqual(['SELECT 0', 'SELECT 1', 'SELECT 2']);
  });
});
