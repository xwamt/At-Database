import { defineStore } from 'pinia';
import { markRaw, ref, shallowRef } from 'vue';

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
  // Result sets can be large; keep them out of deep reactivity and swap by reference.
  const result = shallowRef<QueryWorkspaceResult | null>(null);
  const errorMessage = ref('');
  const statusText = ref('Ready');
  const schemaContext = ref<SchemaContext>({
    tables: [],
    columns: {}
  });

  function initialize(options: { panelId: string; initialSql: string; history?: string[] }): void {
    panelId.value = options.panelId;
    sql.value = options.initialSql || 'SELECT 1';
    history.value = Array.isArray(options.history)
      ? options.history.filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
      : [];
    running.value = false;
    result.value = null;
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
    result.value = markRaw(payload.result);
    errorMessage.value = '';
    statusText.value =
      payload.result.totalCount !== undefined
        ? `${payload.result.rowCount} row(s) / total ${payload.result.totalCount}`
        : `${payload.result.rowCount} row(s)${payload.result.truncated ? ' (truncated)' : ''}`;
  }

  function applyQueryError(payload: QueryErrorMessage): void {
    if (payload.panelId !== panelId.value) {
      return;
    }

    running.value = false;
    result.value = null;
    errorMessage.value = payload.message;
    statusText.value = `Error: ${payload.message}`;
  }

  return {
    panelId,
    sql,
    history,
    running,
    result,
    errorMessage,
    statusText,
    schemaContext,
    initialize,
    setSql,
    pushHistory,
    setSchemaContext,
    startRun,
    applyQueryResult,
    applyQueryError
  };
});
