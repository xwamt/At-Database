<script setup lang="ts">
import { autocompletion, completeFromList, type Completion } from '@codemirror/autocomplete';
import { defaultKeymap } from '@codemirror/commands';
import { sql as sqlLanguage } from '@codemirror/lang-sql';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import DataGrid from '../components/DataGrid/DataGrid.vue';
import { useQueryWorkspaceStore, type SchemaContext } from '../stores/queryWorkspace';
import { formatSqlText } from '../utils/sqlFormat';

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
let editorView: EditorView | null = null;
const editableCompartment = new Compartment();
const completionCompartment = new Compartment();
let unsubscribeResult: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;
let unsubscribeSchema: (() => void) | null = null;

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

function runQuery(): void {
  if (!editorView) {
    return;
  }
  const sqlText = editorView.state.doc.toString();
  store.setSql(sqlText);
  store.startRun();
  props.vscode.postMessage({
    type: 'executeQuery',
    panelId: store.panelId,
    sql: sqlText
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
    const message = payload as { panelId?: string; result?: unknown };
    if (!message.panelId || !message.result) {
      return;
    }
    store.applyQueryResult({
      panelId: message.panelId,
      result: message.result as Parameters<typeof store.applyQueryResult>[0]['result']
    });
    store.pushHistory(store.sql);
  });

  unsubscribeError = props.bridge.on('queryError', (payload) => {
    const message = payload as { panelId?: string; message?: string };
    if (!message.panelId) {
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
});

watch(
  () => [store.sql, [...store.history]] as const,
  ([sql, history]) => {
    props.bridge.setState({ sql, history });
  }
);

watch(
  () => store.schemaContext,
  () => {
    if (!editorView) {
      return;
    }
    editorView.dispatch({
      effects: completionCompartment.reconfigure(createCompletionExtension())
    });
  },
  { deep: true }
);

onBeforeUnmount(() => {
  unsubscribeResult?.();
  unsubscribeError?.();
  unsubscribeSchema?.();
  editorView?.destroy();
});
</script>

<template>
  <main class="workspace-root dbx-surface">
    <header class="workspace-toolbar dbx-border">
      <button class="dbx-button primary" :disabled="store.running" @click="runQuery">
        {{ store.running ? 'Running...' : 'Run' }}
      </button>
      <button class="dbx-button" :disabled="store.running" @click="formatSql">Format</button>
      <select v-model="selectedHistory" class="history-select" @change="applyHistorySelection">
        <option value="">SQL history</option>
        <option v-for="entry in [...store.history].reverse()" :key="entry" :value="entry">
          {{ entry }}
        </option>
      </select>
      <span class="workspace-hint">Mod-Enter to run</span>
      <span class="workspace-status">{{ store.statusText }}</span>
    </header>

    <section class="workspace-editor dbx-border">
      <div ref="editorHost" class="editor-host"></div>
    </section>

    <section class="workspace-grid">
      <DataGrid :result="store.result" :loading="store.running" :error-message="store.errorMessage" />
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
