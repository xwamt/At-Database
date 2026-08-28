import { defineStore } from 'pinia';
import { computed, markRaw, ref, shallowRef } from 'vue';

export interface QueryWorkspaceResult {
  columns: Array<{ name: string; dataType: string }>;
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  totalCount?: number;
}

export interface QueryResultMessage {
  panelId: string;
  result: QueryWorkspaceResult;
}

export interface QueryResultTab {
  statement: string;
  result: QueryWorkspaceResult | null;
  error?: string;
}

export interface QueryResultsMessage {
  panelId: string;
  entries: Array<{ statement?: unknown; result?: QueryWorkspaceResult; error?: unknown }>;
}

export interface QueryErrorMessage {
  panelId: string;
  message: string;
}

export interface SchemaColumn {
  name: string;
  dataType: string;
}

export interface SchemaContext {
  tables: string[];
  columns: Record<string, SchemaColumn[]>;
}

const MAX_HISTORY_ITEMS = 50;

export const useQueryWorkspaceStore = defineStore('queryWorkspace', () => {
  const panelId = ref('');
  const sql = ref('SELECT 1');
  const history = ref<string[]>([]);
  const running = ref(false);
  // Result sets can be large; keep them out of deep reactivity and swap by
  // reference. One tab per executed statement (TASK-SQL-03); a single
  // statement produces exactly one tab.
  const resultTabs = shallowRef<QueryResultTab[]>([]);
  const activeTabIndex = ref(0);
  const errorMessage = ref('');
  const statusText = ref('Ready');
  const schemaContext = ref<SchemaContext>({
    tables: [],
    columns: {}
  });

  /**
   * The active tab's result. Writable so existing call sites (e.g. optimistic
   * inline-edit updates) can keep assigning `store.result`.
   */
  const result = computed<QueryWorkspaceResult | null>({
    get: () => resultTabs.value[activeTabIndex.value]?.result ?? null,
    set: (next) => {
      const tabs = [...resultTabs.value];
      const tab = tabs[activeTabIndex.value];
      if (!tab) {
        resultTabs.value = next ? [{ statement: '', result: next }] : [];
        activeTabIndex.value = 0;
        return;
      }
      tabs[activeTabIndex.value] = { ...tab, result: next ?? null };
      resultTabs.value = tabs;
    }
  });

  const activeTabError = computed(() => resultTabs.value[activeTabIndex.value]?.error ?? '');

  function initialize(options: { panelId: string; initialSql: string; history?: string[] }): void {
    panelId.value = options.panelId;
    sql.value = options.initialSql || 'SELECT 1';
    history.value = Array.isArray(options.history)
      ? options.history.filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
      : [];
    running.value = false;
    resultTabs.value = [];
    activeTabIndex.value = 0;
    errorMessage.value = '';
    statusText.value = 'Ready';
  }

  function setSql(nextSql: string): void {
    sql.value = nextSql;
  }

  function pushHistory(entry: string): void {
    const normalized = entry.trim();
    if (!normalized) {
      return;
    }
    if (history.value.at(-1) === normalized) {
      return;
    }
    // Replace the array so watchers can track history by reference.
    const next = [...history.value, normalized];
    if (next.length > MAX_HISTORY_ITEMS) {
      next.splice(0, next.length - MAX_HISTORY_ITEMS);
    }
    history.value = next;
  }

  function setSchemaContext(nextContext: SchemaContext): void {
    schemaContext.value = {
      tables: Array.isArray(nextContext.tables) ? [...nextContext.tables] : [],
      columns: nextContext.columns ?? {}
    };
  }

  function startRun(): void {
    running.value = true;
    errorMessage.value = '';
    statusText.value = 'Running...';
  }

  function applyQueryResult(payload: QueryResultMessage): void {
    if (payload.panelId !== panelId.value) {
      return;
    }

    running.value = false;
    resultTabs.value = [{ statement: '', result: markRaw(payload.result) }];
    activeTabIndex.value = 0;
    errorMessage.value = '';
    statusText.value =
      payload.result.totalCount !== undefined
        ? `${payload.result.rowCount} row(s) / total ${payload.result.totalCount}`
        : `${payload.result.rowCount} row(s)${payload.result.truncated ? ' (truncated)' : ''}`;
  }

  /**
   * Applies a multi-statement `queryResults` message: one tab per statement,
   * failed statements keep their error. Returns the ok/failed counts so the
   * view can render a localized summary.
   */
  function applyQueryResults(payload: QueryResultsMessage): { ok: number; failed: number } {
    if (payload.panelId !== panelId.value) {
      return { ok: 0, failed: 0 };
    }

    running.value = false;
    const tabs: QueryResultTab[] = payload.entries.map((entry) => ({
      statement: typeof entry.statement === 'string' ? entry.statement : '',
      result: entry.result ? markRaw(entry.result) : null,
      error: typeof entry.error === 'string' ? entry.error : undefined
    }));
    resultTabs.value = tabs;
    activeTabIndex.value = 0;
    errorMessage.value = '';

    const failed = tabs.filter((tab) => tab.error !== undefined).length;
    const ok = tabs.length - failed;
    statusText.value = `${ok} ok / ${failed} failed`;
    return { ok, failed };
  }

  function setActiveTab(index: number): void {
    const max = resultTabs.value.length - 1;
    activeTabIndex.value = Math.max(0, Math.min(max, Math.trunc(index)));
  }

  function applyQueryError(payload: QueryErrorMessage): void {
    if (payload.panelId !== panelId.value) {
      return;
    }

    running.value = false;
    resultTabs.value = [];
    activeTabIndex.value = 0;
    errorMessage.value = payload.message;
    statusText.value = `Error: ${payload.message}`;
  }

  return {
    panelId,
    sql,
    history,
    running,
    result,
    resultTabs,
    activeTabIndex,
    activeTabError,
    errorMessage,
    statusText,
    schemaContext,
    initialize,
    setSql,
    pushHistory,
    setSchemaContext,
    startRun,
    applyQueryResult,
    applyQueryResults,
    setActiveTab,
    applyQueryError
  };
});
