<script setup lang="ts">
import { autocompletion, completeFromList, type Completion } from '@codemirror/autocomplete';
import { defaultKeymap } from '@codemirror/commands';
import { sql as sqlLanguage } from '@codemirror/lang-sql';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { computed, markRaw, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import DbxDataGrid from '../components/dbx/DbxDataGrid.vue';
import { pickSqlToRun } from '../lib/dbx/pickSqlToRun';
import { shouldAcceptResponse } from '../lib/dbx/staleResponse';
import { useQueryWorkspaceStore, type SchemaContext } from '../stores/queryWorkspace';
import { formatSqlText } from '../utils/sqlFormat';
import { t } from '../i18n';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

interface BridgeApi {
  on(type: string, handler: (payload: unknown) => void): () => void;
  setState<T>(state: T): void;
}

const props = defineProps<{
  vscode: VsCodeApi;
  bridge: BridgeApi;
  panelId: string;
  initialSql: string;
  history: string[];
}>();

const store = useQueryWorkspaceStore();
const editorHost = ref<HTMLElement | null>(null);
const selectedHistory = ref('');
const confirmRequest = ref<{
  requestId: string;
  sql: string;
  reason?: string;
  findings?: Array<{ statement: string; reason: string }>;
} | null>(null);
let editorView: EditorView | null = null;
const editableCompartment = new Compartment();
const completionCompartment = new Compartment();
let unsubscribeResult: (() => void) | null = null;
let unsubscribeResults: (() => void) | null = null;
let unsubscribePageResult: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;
let unsubscribeSchema: (() => void) | null = null;
let unsubscribeConfirm: (() => void) | null = null;
let unsubscribeCellUpdated: (() => void) | null = null;
let unsubscribeCellError: (() => void) | null = null;
const gridRef = ref<InstanceType<typeof DbxDataGrid> | null>(null);
const editableTable = ref(inferTableName(props.initialSql));
const pendingCellEdits = new Map<string, { rowIndex: number; column: string; value: unknown }>();
const primaryKeyColumn = computed(() => {
  const columns = store.result?.columns ?? [];
  return columns.some((column) => column.name === 'id') ? 'id' : '';
});

const historyNewestFirst = computed(() => [...store.history].reverse());

// Monotonic request id; responses carrying a stale requestId are dropped
// (TASK-SQL-13). Responses without a requestId are accepted for compatibility.
let queryRequestSeq = 0;
let activeQueryRequestId = 0;

function nextQueryRequestId(): number {
  activeQueryRequestId = ++queryRequestSeq;
  return activeQueryRequestId;
}

function isStaleQueryResponse(requestId: unknown): boolean {
  const incoming =
    requestId === undefined || requestId === null ? undefined : String(requestId);
  return !shouldAcceptResponse(String(activeQueryRequestId), incoming);
}

// Tracks whether the editor has a non-whitespace selection so the Run button
// can switch to "Run Selection" (TASK-SQL-02).
const hasRunnableSelection = ref(false);

function currentSelectionText(): string {
  if (!editorView) {
    return '';
  }
  const main = editorView.state.selection.main;
  return main.empty ? '' : editorView.state.sliceDoc(main.from, main.to);
}

function buildSchemaCompletions(context: SchemaContext): Completion[] {
  const completions: Completion[] = [];
  for (const table of context.tables) {
    completions.push({ label: table, type: 'variable', detail: 'table' });
    const columns = context.columns[table] ?? [];
    for (const column of columns) {
      completions.push({
        label: `${table}.${column.name}`,
        type: 'property',
        detail: column.dataType
      });
      completions.push({
        label: column.name,
        type: 'property',
        detail: `${table}.${column.dataType}`
      });
    }
  }
  return completions;
}

function createCompletionExtension() {
  return autocompletion({
    override: [completeFromList(buildSchemaCompletions(store.schemaContext))]
  });
}

function replaceEditorSql(nextSql: string): void {
  if (!editorView) {
    return;
  }
  editorView.dispatch({
    changes: {
      from: 0,
      to: editorView.state.doc.length,
      insert: nextSql
    }
  });
}

// The SQL actually sent to the host on the last run; multi-statement history
// entries should record what ran (a selection), not the whole document.
let lastRunSql = '';

function runQuery(): void {
  if (!editorView) {
    return;
  }
  const fullText = editorView.state.doc.toString();
  const sqlText = pickSqlToRun(fullText, currentSelectionText());
  lastRunSql = sqlText;
  store.setSql(fullText);
  store.startRun();
  editableTable.value = inferTableName(sqlText);
  gridRef.value?.resetView();
  props.vscode.postMessage({
    type: 'executeQuery',
    panelId: store.panelId,
    requestId: nextQueryRequestId(),
    sql: sqlText
  });
}

function handleFetchPage(payload: {
  offset: number;
  limit: number;
  sort?: { column: string; dir: 'asc' | 'desc' };
  filter?: { column: string; value: string };
}): void {
  props.vscode.postMessage({
    type: 'fetchPage',
    panelId: store.panelId,
    requestId: nextQueryRequestId(),
    ...payload
  });
}

function handleUpdateCell(payload: {
  requestId?: string;
  rowIndex: number;
  table?: string;
  pk?: Record<string, unknown>;
  column: string;
  value: string | null;
}): void {
  pendingCellEdits.set(payload.requestId, {
    rowIndex: payload.rowIndex,
    column: payload.column,
    value: payload.value
  });
  props.vscode.postMessage({
    type: 'updateCell',
    panelId: store.panelId,
    requestId: payload.requestId,
    table: payload.table,
    pk: payload.pk,
    column: payload.column,
    value: payload.value
  });
}

/** Forwards a grid export request to the host (TASK-SQL-06). */
function handleExportResults(payload: { format: 'csv' | 'json' }): void {
  const current = store.result;
  if (!current || current.rows.length === 0) {
    return;
  }
  props.vscode.postMessage({
    type: 'exportResults',
    panelId: store.panelId,
    format: payload.format,
    columns: current.columns.map((column) => column.name),
    rows: current.rows
  });
}

function applyHistorySelection(): void {
  const sqlText = selectedHistory.value;
  if (!sqlText) {
    return;
  }
  store.setSql(sqlText);
  replaceEditorSql(sqlText);
  selectedHistory.value = '';
}

function formatSql(): void {
  if (!editorView) {
    return;
  }
  const sqlText = editorView.state.doc.toString();
  const formatted = formatSqlText(sqlText);
  store.setSql(formatted);
  replaceEditorSql(formatted);
}

function replyDestructiveConfirmation(approved: boolean): void {
  if (!confirmRequest.value) {
    return;
  }

  const requestId = confirmRequest.value.requestId;
  confirmRequest.value = null;
  props.vscode.postMessage({
    type: 'confirmDestructive',
    panelId: store.panelId,
    requestId,
    approved
  });
}

function attachEditor(): void {
  if (!editorHost.value) {
    return;
  }

  const runBinding = {
    key: 'Mod-Enter',
    run: () => {
      runQuery();
      return true;
    }
  };

  editorView = new EditorView({
    state: EditorState.create({
      doc: store.sql,
      extensions: [
        sqlLanguage(),
        keymap.of([...defaultKeymap, runBinding]),
        completionCompartment.of(createCompletionExtension()),
        EditorView.lineWrapping,
        editableCompartment.of(EditorView.editable.of(true)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            store.setSql(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const main = update.state.selection.main;
            hasRunnableSelection.value =
              !main.empty && update.state.sliceDoc(main.from, main.to).trim().length > 0;
          }
        })
      ]
    }),
    parent: editorHost.value
  });
}

onMounted(() => {
  store.initialize({
    panelId: props.panelId,
    initialSql: props.initialSql || 'SELECT 1',
    history: props.history
  });

  attachEditor();
  props.vscode.postMessage({
    type: 'ready',
    panelId: store.panelId
  });

  unsubscribeResult = props.bridge.on('queryResult', (payload) => {
    const message = payload as { panelId?: string; requestId?: unknown; result?: unknown };
    if (!message.panelId || !message.result || isStaleQueryResponse(message.requestId)) {
      return;
    }
    store.applyQueryResult({
      panelId: message.panelId,
      result: message.result as Parameters<typeof store.applyQueryResult>[0]['result']
    });
    store.pushHistory(lastRunSql || store.sql);
  });

  // Multi-statement runs reply with one entry per statement (TASK-SQL-03).
  unsubscribeResults = props.bridge.on('queryResults', (payload) => {
    const message = payload as { panelId?: string; requestId?: unknown; entries?: unknown };
    if (!message.panelId || !Array.isArray(message.entries) || isStaleQueryResponse(message.requestId)) {
      return;
    }
    const { ok, failed } = store.applyQueryResults({
      panelId: message.panelId,
      entries: message.entries as Parameters<typeof store.applyQueryResults>[0]['entries']
    });
    if (message.panelId === store.panelId) {
      store.statusText = t('queryWorkspace.multiStatementStatus', { ok, failed });
      store.pushHistory(lastRunSql || store.sql);
    }
  });

  unsubscribePageResult = props.bridge.on('pageResult', (payload) => {
    const message = payload as { panelId?: string; requestId?: unknown; result?: unknown };
    if (!message.panelId || !message.result || isStaleQueryResponse(message.requestId)) {
      return;
    }
    store.applyQueryResult({
      panelId: message.panelId,
      result: message.result as Parameters<typeof store.applyQueryResult>[0]['result']
    });
  });

  unsubscribeError = props.bridge.on('queryError', (payload) => {
    const message = payload as { panelId?: string; requestId?: unknown; message?: string };
    if (!message.panelId || isStaleQueryResponse(message.requestId)) {
      return;
    }
    store.applyQueryError({
      panelId: message.panelId,
      message: String(message.message ?? 'Unknown error')
    });
  });

  unsubscribeSchema = props.bridge.on('schemaContext', (payload) => {
    const message = payload as {
      panelId?: string;
      tables?: string[];
      columns?: Record<string, Array<{ name: string; dataType: string }>>;
    };
    if (!message.panelId || message.panelId !== store.panelId) {
      return;
    }
    store.setSchemaContext({
      tables: Array.isArray(message.tables) ? message.tables : [],
      columns: message.columns ?? {}
    });
  });

  unsubscribeConfirm = props.bridge.on('requestConfirm', (payload) => {
    const message = payload as {
      panelId?: string;
      requestId?: string;
      sql?: string;
      reason?: string;
      findings?: Array<{ statement?: unknown; reason?: unknown }>;
    };
    if (!message.panelId || message.panelId !== store.panelId || !message.requestId) {
      return;
    }
    store.running = false;
    store.statusText = t('queryWorkspace.confirmationRequired');
    // TASK-SQL-05: show every flagged statement with its reason.
    const findings = Array.isArray(message.findings)
      ? message.findings
          .filter((finding) => finding && typeof finding === 'object')
          .map((finding) => ({
            statement: String(finding.statement ?? ''),
            reason: String(finding.reason ?? '')
          }))
      : undefined;
    confirmRequest.value = {
      requestId: message.requestId,
      sql: String(message.sql ?? ''),
      reason: message.reason,
      findings: findings && findings.length > 0 ? findings : undefined
    };
  });

  unsubscribeCellUpdated = props.bridge.on('cellUpdated', (payload) => {
    const message = payload as {
      panelId?: string;
      requestId?: string;
      affectedRows?: number;
    };
    if (!message.panelId || message.panelId !== store.panelId || !message.requestId) {
      return;
    }
    const pending = pendingCellEdits.get(message.requestId);
    pendingCellEdits.delete(message.requestId);
    if (!pending || !store.result) {
      return;
    }
    const rows = [...store.result.rows];
    const row = rows[pending.rowIndex];
    if (row) {
      rows[pending.rowIndex] = { ...row, [pending.column]: pending.value };
      store.result = markRaw({
        ...store.result,
        rows
      });
    }
    store.statusText = t('queryWorkspace.updatedRows', { count: message.affectedRows ?? 0 });
  });

  unsubscribeCellError = props.bridge.on('cellError', (payload) => {
    const message = payload as {
      panelId?: string;
      requestId?: string;
      message?: string;
    };
    if (!message.panelId || message.panelId !== store.panelId) {
      return;
    }
    if (message.requestId) {
      pendingCellEdits.delete(message.requestId);
    }
    const nextMessage = String(message.message ?? t('queryWorkspace.inlineEditFailed'));
    store.errorMessage = nextMessage;
    store.statusText = `Error: ${nextMessage}`;
  });
});

const PERSIST_STATE_DEBOUNCE_MS = 500;
let persistStateTimer: ReturnType<typeof setTimeout> | null = null;

function flushPersistedState(): void {
  persistStateTimer = null;
  props.bridge.setState({ sql: store.sql, history: [...store.history] });
}

// history is replaced by reference in the store, so no per-run array copy is
// needed here; persisting is debounced so typing does not spam setState.
watch(
  () => [store.sql, store.history] as const,
  () => {
    if (persistStateTimer !== null) {
      clearTimeout(persistStateTimer);
    }
    persistStateTimer = setTimeout(flushPersistedState, PERSIST_STATE_DEBOUNCE_MS);
  }
);

// setSchemaContext replaces the whole object, so a reference watch suffices.
watch(
  () => store.schemaContext,
  () => {
    if (!editorView) {
      return;
    }
    editorView.dispatch({
      effects: completionCompartment.reconfigure(createCompletionExtension())
    });
  }
);

onBeforeUnmount(() => {
  if (persistStateTimer !== null) {
    clearTimeout(persistStateTimer);
    flushPersistedState();
  }
  unsubscribeResult?.();
  unsubscribeResults?.();
  unsubscribePageResult?.();
  unsubscribeError?.();
  unsubscribeSchema?.();
  unsubscribeConfirm?.();
  unsubscribeCellUpdated?.();
  unsubscribeCellError?.();
  editorView?.destroy();
});

function inferTableName(sql: string): string {
  const normalized = sql.trim().replace(/;+\s*$/g, '');
  const match = /\bfrom\s+["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?/i.exec(normalized);
  return match?.[1] ?? '';
}
</script>

<template>
  <main class="workspace-root dbx-surface">
    <header class="workspace-toolbar dbx-border">
      <button class="dbx-button primary" :disabled="store.running" @click="runQuery">
        {{
          store.running
            ? t('queryWorkspace.running')
            : hasRunnableSelection
              ? t('queryWorkspace.runSelection')
              : t('queryWorkspace.run')
        }}
      </button>
      <button class="dbx-button" :disabled="store.running" @click="formatSql">
        {{ t('queryWorkspace.format') }}
      </button>
      <select v-model="selectedHistory" class="history-select" @change="applyHistorySelection">
        <option value="">{{ t('queryWorkspace.sqlHistory') }}</option>
        <option v-for="entry in historyNewestFirst" :key="entry" :value="entry">
          {{ entry }}
        </option>
      </select>
      <span class="workspace-hint">{{ t('queryWorkspace.modEnterHint') }}</span>
      <span class="workspace-status">{{ store.statusText }}</span>
    </header>

    <section class="workspace-editor dbx-border">
      <div ref="editorHost" class="editor-host"></div>
    </section>

    <section class="workspace-grid">
      <nav v-if="store.resultTabs.length > 1" class="result-tabs">
        <button
          v-for="(tab, index) in store.resultTabs"
          :key="index"
          type="button"
          class="result-tab"
          :class="{ active: index === store.activeTabIndex, error: tab.error !== undefined }"
          :title="tab.statement"
          @click="store.setActiveTab(index)"
        >
          <span class="result-tab-index">{{ index + 1 }}</span>
          <span class="result-tab-label">{{ tab.statement.slice(0, 40) || `#${index + 1}` }}</span>
        </button>
      </nav>
      <DbxDataGrid
        ref="gridRef"
        :result="store.result"
        :loading="store.running"
        :error-message="store.errorMessage || store.activeTabError"
        :editable="false"
        edit-mode="none"
        :table-name="editableTable"
        :primary-key-columns="primaryKeyColumn ? [primaryKeyColumn] : []"
        context="results"
        :paginated="store.resultTabs.length <= 1"
        @fetch-page="handleFetchPage"
        @update-cell="handleUpdateCell"
        @export-results="handleExportResults"
      />
    </section>
    <section v-if="confirmRequest" class="confirm-overlay">
      <div class="confirm-modal dbx-border">
        <h2>{{ t('queryWorkspace.safetyTitle') }}</h2>
        <p>{{ confirmRequest.reason ?? t('queryWorkspace.confirmDesc') }}</p>
        <ul v-if="confirmRequest.findings" class="confirm-findings">
          <li v-for="(finding, index) in confirmRequest.findings" :key="index">
            <span class="confirm-finding-reason">{{ finding.reason }}</span>
            <code class="confirm-finding-sql">{{ finding.statement }}</code>
          </li>
        </ul>
        <pre v-else class="confirm-sql">{{ confirmRequest.sql }}</pre>
        <div class="confirm-actions">
          <button class="dbx-button" @click="replyDestructiveConfirmation(false)">
            {{ t('queryWorkspace.cancel') }}
          </button>
          <button class="dbx-button primary danger" @click="replyDestructiveConfirmation(true)">
            {{ t('queryWorkspace.executeAnyway') }}
          </button>
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
.workspace-root {
  height: 100vh;
  display: grid;
  grid-template-rows: auto minmax(140px, 36vh) minmax(0, 1fr);
}

.workspace-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  border-bottom: 1px solid var(--atdb-border);
  padding: 8px;
}

.workspace-hint {
  font-size: 12px;
  opacity: 0.75;
}

.workspace-status {
  margin-left: auto;
  font-size: 12px;
  opacity: 0.85;
}

.workspace-editor {
  border-bottom: 1px solid var(--atdb-border);
  min-height: 0;
  overflow: hidden;
}

.editor-host {
  height: 100%;
}

.workspace-grid {
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.workspace-grid > :last-child {
  flex: 1;
  min-height: 0;
}

.result-tabs {
  display: flex;
  gap: 2px;
  padding: 4px 8px 0;
  border-bottom: 1px solid var(--atdb-border);
  overflow-x: auto;
  flex-shrink: 0;
}

.result-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  border: 1px solid var(--atdb-border);
  border-bottom: 0;
  border-radius: 6px 6px 0 0;
  background: transparent;
  color: var(--atdb-fg);
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
  opacity: 0.75;
}

.result-tab.active {
  background: var(--atdb-input-bg);
  opacity: 1;
  font-weight: 600;
}

.result-tab.error {
  color: var(--vscode-errorForeground, #f48771);
}

.result-tab-index {
  font-weight: 700;
  opacity: 0.7;
}

.result-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
}

.confirm-findings {
  margin: 0;
  padding: 0 0 0 18px;
  display: grid;
  gap: 6px;
  max-height: 30vh;
  overflow: auto;
  font-size: 12px;
}

.confirm-findings li {
  display: grid;
  gap: 2px;
}

.confirm-finding-reason {
  font-weight: 600;
}

.confirm-finding-sql {
  border: 1px solid var(--atdb-border);
  border-radius: 4px;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
  padding: 4px 6px;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
}

.confirm-overlay {
  position: fixed;
  inset: 0;
  background: color-mix(in srgb, var(--atdb-bg) 70%, transparent);
  display: grid;
  place-items: center;
  padding: 16px;
}

.confirm-modal {
  width: min(720px, calc(100vw - 32px));
  border: 1px solid var(--atdb-border);
  border-radius: 8px;
  background: var(--atdb-bg);
  color: var(--atdb-fg);
  display: grid;
  gap: 10px;
  padding: 14px;
}

.confirm-modal h2 {
  margin: 0;
  font-size: 14px;
}

.confirm-modal p {
  margin: 0;
  font-size: 12px;
  opacity: 0.86;
}

.confirm-sql {
  margin: 0;
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
  max-height: 30vh;
  overflow: auto;
  padding: 10px;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
  font-size: 12px;
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

:deep(.cm-editor) {
  height: 100%;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
}

:deep(.cm-scroller) {
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
  font-size: var(--vscode-editor-font-size, 13px);
}

.dbx-button {
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.dbx-button.primary {
  background: var(--atdb-button-bg);
  color: var(--atdb-button-fg);
}

.dbx-button.primary.danger {
  border-color: var(--vscode-errorForeground, #f48771);
}

.history-select {
  min-width: 220px;
  max-width: 40vw;
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
  padding: 6px 8px;
  font-size: 12px;
}

.dbx-button:disabled {
  opacity: 0.65;
  cursor: default;
}
</style>
