import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface QueryWorkspaceResult {
  columns: Array<{ name: string; dataType: string }>;
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export interface QueryResultMessage {
  panelId: string;
  result: QueryWorkspaceResult;
}

export interface QueryErrorMessage {
  panelId: string;
  message: string;
}

export const useQueryWorkspaceStore = defineStore('queryWorkspace', () => {
  const panelId = ref('');
  const sql = ref('SELECT 1');
  const running = ref(false);
  const result = ref<QueryWorkspaceResult | null>(null);
  const errorMessage = ref('');
  const statusText = ref('Ready');

  function initialize(options: { panelId: string; initialSql: string }): void {
    panelId.value = options.panelId;
    sql.value = options.initialSql || 'SELECT 1';
    running.value = false;
    result.value = null;
    errorMessage.value = '';
    statusText.value = 'Ready';
  }

  function setSql(nextSql: string): void {
    sql.value = nextSql;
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
    result.value = payload.result;
    errorMessage.value = '';
    statusText.value = `${payload.result.rowCount} row(s)${
      payload.result.truncated ? ' (truncated)' : ''
    }`;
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
    running,
    result,
    errorMessage,
    statusText,
    initialize,
    setSql,
    startRun,
    applyQueryResult,
    applyQueryError
  };
});
