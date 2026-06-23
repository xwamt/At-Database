<script setup lang="ts">
import { defaultKeymap } from '@codemirror/commands';
import { sql as sqlLanguage } from '@codemirror/lang-sql';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import DataGrid from '../components/DataGrid/DataGrid.vue';
import { useQueryWorkspaceStore } from '../stores/queryWorkspace';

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
}>();

const store = useQueryWorkspaceStore();
const editorHost = ref<HTMLElement | null>(null);
let editorView: EditorView | null = null;
const editableCompartment = new Compartment();
let unsubscribeResult: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;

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
    initialSql: props.initialSql || 'SELECT 1'
  });

  attachEditor();

  unsubscribeResult = props.bridge.on('queryResult', (payload) => {
    const message = payload as { panelId?: string; result?: unknown };
    if (!message.panelId || !message.result) {
      return;
    }
    store.applyQueryResult({
      panelId: message.panelId,
      result: message.result as Parameters<typeof store.applyQueryResult>[0]['result']
    });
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
});

watch(
  () => store.sql,
  (sql) => {
    props.bridge.setState({ sql });
  }
);

onBeforeUnmount(() => {
  unsubscribeResult?.();
  unsubscribeError?.();
  editorView?.destroy();
});
</script>

<template>
  <main class="workspace-root dbx-surface">
    <header class="workspace-toolbar dbx-border">
      <button class="dbx-button primary" :disabled="store.running" @click="runQuery">
        {{ store.running ? 'Running...' : 'Run' }}
      </button>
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

.dbx-button:disabled {
  opacity: 0.65;
  cursor: default;
}
</style>
