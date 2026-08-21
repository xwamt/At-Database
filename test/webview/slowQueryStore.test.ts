import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSlowQueryStore } from '../../webview/stores/slowQuery';

describe('slowQuery store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('initializes store state', () => {
    const store = useSlowQueryStore();
    store.initialize({
      panelId: 'p1',
      connectionId: 'c1',
      connectionLabel: 'Prod DB',
      driver: 'postgresql'
    });

    expect(store.panelId).toBe('p1');
    expect(store.connectionId).toBe('c1');
    expect(store.connectionLabel).toBe('Prod DB');
    expect(store.driver).toBe('postgresql');
    expect(store.activeTab).toBe('processlist');
    expect(store.processes).toEqual([]);
    expect(store.slowQueries).toEqual([]);
  });

  it('sets diagnostics data and handles notices', () => {
    const store = useSlowQueryStore();
    store.initialize({
      panelId: 'p1',
      connectionId: 'c1',
      connectionLabel: 'MySQL DB',
      driver: 'mysql'
    });

    store.setDiagnosticsData({
      processes: [
        {
          id: '1',
          user: 'root',
          host: 'localhost',
          db: 'test',
          command: 'Query',
          time: 5,
          state: 'executing',
          info: 'SELECT 1'
        }
      ],
      slowQueries: [],
      hasDigestSupport: false,
      digestNotice: 'performance_schema disabled'
    });

    expect(store.processes).toHaveLength(1);
    expect(store.hasDigestSupport).toBe(false);
    expect(store.digestNotice).toBe('performance_schema disabled');
  });

  it('handles error states', () => {
    const store = useSlowQueryStore();
    store.loading = true;
    store.setError('Access denied');
    expect(store.error).toBe('Access denied');
    expect(store.loading).toBe(false);
  });

  it('resets loading state when diagnostics data is received', () => {
    const store = useSlowQueryStore();
    store.initialize({
      panelId: 'p1',
      connectionId: 'c1',
      connectionLabel: 'MySQL DB',
      driver: 'mysql'
    });
    store.loading = true;

    const mockDiagnostics = {
      processes: [
        {
          id: '1',
          user: 'root',
          host: 'localhost',
          db: 'test',
          command: 'Query',
          time: 5,
          state: 'executing',
          info: 'SHOW FULL PROCESSLIST'
        }
      ],
      slowQueries: [],
      hasDigestSupport: true
    };

    store.setDiagnosticsData(mockDiagnostics);
    expect(store.loading).toBe(false);
    expect(store.processes).toHaveLength(1);
    expect(store.processes[0].info).toBe('SHOW FULL PROCESSLIST');
  });
});
