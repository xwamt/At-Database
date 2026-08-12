<script setup lang="ts">
import { onMounted, computed, ref } from 'vue';
import '../theme/ide-variables.css';
import DbxDataGrid, { type DbxGridResult } from '../components/dbx/DbxDataGrid.vue';
import type { PendingGridChange } from '../lib/dbx/gridEditState';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

interface BridgeApi {
  on(type: string, handler: (payload: unknown) => void): () => void;
}

const props = defineProps<{
  vscode: VsCodeApi;
  bridge: BridgeApi;
  panelId: string;
  tableName: string;
  database: string;
  schema: string;
  driver: string;
  connectionLabel: string;
  columnCount: number;
}>();

const result = ref<DbxGridResult | null>(null);
const loading = ref(false);
const errorMessage = ref('');
const toastMessage = ref('');
const tableMeta = ref<{
  editable: boolean;
  primaryKeyColumns: string[];
  readOnlyColumns: string[];
  reason?: string;
}>({
  editable: false,
  primaryKeyColumns: [],
  readOnlyColumns: []
});

const fieldCount = computed(() => result.value?.columns.length ?? 0);
const locationPrefix = computed(() =>
  props.driver === 'mysql' ? props.database : props.schema
);

function mapResult(raw: {
  columns: Array<{ name: string; dataType?: string }>;
  rows: Record<string, unknown>[];
  totalCount?: number;
}): DbxGridResult {
  return {
    columns: raw.columns.map((c) => ({
      name: c.name,
      dataType: c.dataType ?? ''
    })),
    rows: raw.rows,
    totalCount: raw.totalCount
  };
}

function showToast(message: string): void {
  toastMessage.value = message;
}

function dismissToast(): void {
  toastMessage.value = '';
}

function handleReload(): void {
  props.vscode.postMessage({ type: 'reload', panelId: props.panelId });
}

function handleFetchPage(payload: {
  offset: number;
  limit: number;
  sort?: { column: string; dir: 'asc' | 'desc' };
  filter?: { column: string; value: string };
}): void {
  props.vscode.postMessage({ type: 'fetchPage', panelId: props.panelId, ...payload });
}

function handleCommit(payload: { changes: PendingGridChange[] }): void {
  props.vscode.postMessage({
    type: 'commit',
    panelId: props.panelId,
    changes: payload.changes
  });
}

onMounted(() => {
  loading.value = true;
  props.vscode.postMessage({ type: 'ready', panelId: props.panelId });

  props.bridge.on('queryResult', (payload) => {
    const msg = payload as {
      panelId?: string;
      result?: DbxGridResult;
      tableMeta?: {
        editable?: boolean;
        primaryKeyColumns?: string[];
        readOnlyColumns?: string[];
        reason?: string;
      };
    };
    if (msg.panelId !== props.panelId || !msg.result) return;
    result.value = mapResult(msg.result);
    if (msg.tableMeta) {
      tableMeta.value = {
        editable: Boolean(msg.tableMeta.editable),
        primaryKeyColumns: Array.isArray(msg.tableMeta.primaryKeyColumns)
          ? msg.tableMeta.primaryKeyColumns
          : [],
        readOnlyColumns: Array.isArray(msg.tableMeta.readOnlyColumns)
          ? msg.tableMeta.readOnlyColumns
          : [],
        reason: msg.tableMeta.reason
      };
    }
    loading.value = false;
    errorMessage.value = '';
  });

  props.bridge.on('queryError', (payload) => {
    const msg = payload as { panelId?: string; message?: string };
    if (msg.panelId !== props.panelId) return;
    loading.value = false;
    const message = String(msg.message ?? 'Error');
    if (result.value) {
      showToast(message);
      return;
    }
    errorMessage.value = message;
  });

  props.bridge.on('commitError', (payload) => {
    const msg = payload as { panelId?: string; message?: string };
    if (msg.panelId !== props.panelId) return;
    loading.value = false;
    showToast(String(msg.message ?? '提交失败'));
  });

  props.bridge.on('pageResult', (payload) => {
    const msg = payload as {
      panelId?: string;
      result?: DbxGridResult;
      tableMeta?: {
        editable?: boolean;
        primaryKeyColumns?: string[];
        readOnlyColumns?: string[];
        reason?: string;
      };
    };
    if (msg.panelId !== props.panelId || !msg.result) return;
    result.value = mapResult(msg.result);
    if (msg.tableMeta) {
      tableMeta.value = {
        editable: Boolean(msg.tableMeta.editable),
        primaryKeyColumns: Array.isArray(msg.tableMeta.primaryKeyColumns)
          ? msg.tableMeta.primaryKeyColumns
          : [],
        readOnlyColumns: Array.isArray(msg.tableMeta.readOnlyColumns)
          ? msg.tableMeta.readOnlyColumns
          : [],
        reason: msg.tableMeta.reason
      };
    }
    loading.value = false;
  });
});
</script>

<template>
  <div class="table-data-root">
    <header class="table-data-header">
      <span class="dbx-badge-table">数据表</span>
      <span class="dbx-chip">{{ tableName }}</span>
      <span class="dbx-chip dbx-chip-muted">
        <template v-if="locationPrefix">{{ locationPrefix }}@</template>{{ connectionLabel }}
      </span>
      <span class="dbx-chip dbx-chip-muted">{{ fieldCount }} 字段</span>
      <span v-if="tableMeta.reason" class="dbx-chip dbx-chip-muted">{{ tableMeta.reason }}</span>
      <span class="header-spacer" />
      <button type="button" class="dbx-btn">字段筛选</button>
      <button type="button" class="dbx-btn">表属性</button>
    </header>

    <DbxDataGrid
      class="table-data-grid"
      :result="result"
      :loading="loading"
      :error-message="errorMessage"
      :editable="tableMeta.editable"
      :edit-mode="tableMeta.editable ? 'staged' : 'none'"
      :primary-key-columns="tableMeta.primaryKeyColumns"
      :read-only-columns="tableMeta.readOnlyColumns"
      :table-name="tableName"
      context="table"
      @reload="handleReload"
      @fetch-page="handleFetchPage"
      @commit="handleCommit"
    />

    <div v-if="toastMessage" class="table-data-toast-overlay" @click="dismissToast">
      <div class="table-data-toast" role="alert" @click.stop>
        <p class="table-data-toast-title">操作失败</p>
        <p class="table-data-toast-message">{{ toastMessage }}</p>
        <button type="button" class="dbx-btn dbx-btn-primary" @click="dismissToast">确定</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.table-data-root {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
}

.table-data-header {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 80%, transparent);
  flex-shrink: 0;
  font-size: 12px;
}

.header-spacer {
  flex: 1;
}

.table-data-grid {
  flex: 1;
  min-height: 0;
}

.table-data-toast-overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--background) 35%, transparent);
  padding: 16px;
}

.table-data-toast {
  width: min(420px, calc(100vw - 32px));
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--vscode-editor-background, var(--background));
  color: var(--foreground);
  box-shadow: 0 8px 28px color-mix(in srgb, var(--foreground) 22%, transparent);
  padding: 16px;
  display: grid;
  gap: 10px;
}

.table-data-toast-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.table-data-toast-message {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
  color: var(--destructive);
}
</style>
