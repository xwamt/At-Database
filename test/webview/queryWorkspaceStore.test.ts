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

  it('replaces the history array by reference on push so watchers can compare cheaply', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-history-ref', initialSql: 'SELECT 1' });

    const before = store.history;
    store.pushHistory('SELECT 1');
    expect(store.history).not.toBe(before);
    expect(store.history).toEqual(['SELECT 1']);
  });

  it('caps history at 50 entries', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-history-cap', initialSql: 'SELECT 1' });

    for (let i = 0; i < 60; i++) {
      store.pushHistory(`SELECT ${i}`);
    }

    expect(store.history).toHaveLength(50);
    expect(store.history[0]).toBe('SELECT 10');
    expect(store.history.at(-1)).toBe('SELECT 59');
  });

  it('stores results by reference without deep-proxying large row sets', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-raw', initialSql: 'SELECT 1' });

    const payloadResult = {
      columns: [{ name: 'n', dataType: 'int4' }],
      rows: [{ n: 1 }, { n: 2 }],
      rowCount: 2,
      truncated: false
    };
    store.applyQueryResult({ panelId: 'panel-raw', result: payloadResult });

    // markRaw + shallowRef keep the payload identity intact (no reactive proxy).
    expect(store.result).toBe(payloadResult);
    expect(store.result?.rows[0]).toBe(payloadResult.rows[0]);
  });

  it('keeps the single-result compatibility path as one tab', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-single', initialSql: 'SELECT 1' });

    store.applyQueryResult({
      panelId: 'panel-single',
      result: { columns: [], rows: [], rowCount: 0, truncated: false }
    });

    expect(store.resultTabs).toHaveLength(1);
    expect(store.activeTabIndex).toBe(0);
  });

  it('fills one tab per statement from applyQueryResults', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-multi', initialSql: 'SELECT 1; SELECT 2' });
    store.startRun();

    const counts = store.applyQueryResults({
      panelId: 'panel-multi',
      entries: [
        {
          statement: 'SELECT 1',
          result: { columns: [{ name: 'a', dataType: 'int4' }], rows: [{ a: 1 }], rowCount: 1, truncated: false }
        },
        { statement: 'SELECT bad', error: 'syntax error' }
      ]
    });

    expect(counts).toEqual({ ok: 1, failed: 1 });
    expect(store.running).toBe(false);
    expect(store.resultTabs).toHaveLength(2);
    expect(store.activeTabIndex).toBe(0);
    expect(store.result?.rowCount).toBe(1);
    expect(store.resultTabs[1]?.error).toBe('syntax error');
    expect(store.resultTabs[1]?.result).toBeNull();
  });

  it('exposes the active tab error and switches with setActiveTab', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-tabs', initialSql: 'SELECT 1' });
    store.applyQueryResults({
      panelId: 'panel-tabs',
      entries: [
        { statement: 'SELECT 1', result: { columns: [], rows: [], rowCount: 0, truncated: false } },
        { statement: 'SELECT bad', error: 'boom' }
      ]
    });

    expect(store.activeTabError).toBe('');
    store.setActiveTab(1);
    expect(store.activeTabError).toBe('boom');
    expect(store.result).toBeNull();
  });

  it('clamps setActiveTab to the tab range', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-clamp', initialSql: 'SELECT 1' });
    store.applyQueryResults({
      panelId: 'panel-clamp',
      entries: [
        { statement: 'SELECT 1', result: { columns: [], rows: [], rowCount: 0, truncated: false } },
        { statement: 'SELECT 2', result: { columns: [], rows: [], rowCount: 0, truncated: false } }
      ]
    });

    store.setActiveTab(99);
    expect(store.activeTabIndex).toBe(1);
    store.setActiveTab(-5);
    expect(store.activeTabIndex).toBe(0);
  });

  it('ignores applyQueryResults for other panels', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-mine', initialSql: 'SELECT 1' });

    store.applyQueryResults({
      panelId: 'panel-other',
      entries: [{ statement: 'SELECT 1', error: 'x' }]
    });

    expect(store.resultTabs).toHaveLength(0);
  });

  it('supports writing store.result for optimistic cell updates', () => {
    const store = useQueryWorkspaceStore();
    store.initialize({ panelId: 'panel-write', initialSql: 'SELECT 1' });
    store.applyQueryResult({
      panelId: 'panel-write',
      result: {
        columns: [{ name: 'n', dataType: 'int4' }],
        rows: [{ n: 1 }],
        rowCount: 1,
        truncated: false
      }
    });

    store.result = {
      columns: [{ name: 'n', dataType: 'int4' }],
      rows: [{ n: 42 }],
      rowCount: 1,
      truncated: false
    };

    expect(store.result?.rows[0]).toEqual({ n: 42 });
    expect(store.resultTabs).toHaveLength(1);
  });
});
