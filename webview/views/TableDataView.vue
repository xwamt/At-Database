<script setup lang="ts">
import { onMounted, computed, ref, defineAsyncComponent } from 'vue';
import { Terminal, Filter, AlertTriangle } from '@lucide/vue';
import '../theme/ide-variables.css';
import DbxDataGrid, { type DbxGridResult } from '../components/dbx/DbxDataGrid.vue';
import ColumnFilterPopover from '../components/dbx/ColumnFilterPopover.vue';
import TablePropertyDrawer from '../components/dbx/TablePropertyDrawer.vue';
import type { PendingGridChange } from '../lib/dbx/gridEditState';
import { shouldAcceptResponse } from '../lib/dbx/staleResponse';
import type { TableStructure } from '../../src/db/types';
import { t } from '../i18n';

// Lazily loaded so CodeMirror + sql-formatter stay out of the table-data
// entry bundle until the user actually opens the SQL console.
const SqlConsole = defineAsyncComponent(() => import('../components/dbx/SqlConsole.vue'));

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
const showSqlConsole = ref(false);
const sqlText = ref(`SELECT * FROM ${props.tableName} LIMIT 50`);
const sqlLoading = ref(false);
const columnFilterOpen = ref(false);
const visibleColumns = ref<string[]>([]);
const tableDrawerOpen = ref(false);
const structureData = ref<TableStructure | null>(null);
const structureLoading = ref(false);
const confirmRequest = ref<{
  requestId: string;
  sql: string;
  reason?: string;
  findings?: Array<{ statement: string; reason: string }>;
} | null>(null);
const currentWhere = ref('');
const currentOrderBy = ref('');
const isCustomQuery = ref(false);

// Monotonic request id shared by fetchPage / executeSql / reload so a slow
// stale response cannot overwrite a newer one (TASK-SQL-13). Responses
// without a requestId (initial load, commit refresh) stay accepted.
let requestSeq = 0;
let activeRequestId = 0;

function nextRequestId(): string {
  activeRequestId = ++requestSeq;
  return String(activeRequestId);
}

function isStaleResponse(requestId: unknown): boolean {
  const incoming =
    requestId === undefined || requestId === null ? undefined : String(requestId);
  return !shouldAcceptResponse(String(activeRequestId), incoming);
}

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

function updateBaseSql(): void {
  const wherePart = currentWhere.value.trim() ? ` WHERE ${currentWhere.value.trim().replace(/^WHERE\s+/i, '')}` : '';
  const orderPart = currentOrderBy.value.trim() ? ` ORDER BY ${currentOrderBy.value.trim().replace(/^ORDER\s+BY\s+/i, '')}` : '';
  sqlText.value = `SELECT * FROM ${props.tableName}${wherePart}${orderPart} LIMIT 50`;
}

function handleReload(): void {
  isCustomQuery.value = false;
  // A reload invalidates any in-flight paged/custom requests; the reload
  // response itself arrives without a requestId and is accepted.
  nextRequestId();
  props.vscode.postMessage({
    type: 'reload',
    panelId: props.panelId
  });
}

function handleFetchPage(payload: {
  offset: number;
  limit: number;
  sort?: { column: string; dir: 'asc' | 'desc' };
  filter?: { column: string; value: string };
  customWhere?: string;
  customOrderBy?: string;
}): void {
  props.vscode.postMessage({
    type: 'fetchPage',
    panelId: props.panelId,
    requestId: nextRequestId(),
    ...payload
  });
}

function handleCommit(payload: { changes: PendingGridChange[] }): void {
  props.vscode.postMessage({
    type: 'commit',
    panelId: props.panelId,
    changes: payload.changes
  });
}

function handleExecuteSql(sql: string): void {
  sqlLoading.value = true;
  props.vscode.postMessage({
    type: 'executeSql',
    panelId: props.panelId,
    requestId: nextRequestId(),
    sql
  });
}

/** Forwards a grid export request to the host (TASK-SQL-06). */
function handleExportResults(payload: { format: 'csv' | 'json' }): void {
  const current = result.value;
  if (!current || current.rows.length === 0) {
    return;
  }
  props.vscode.postMessage({
    type: 'exportResults',
    panelId: props.panelId,
    format: payload.format,
    columns: current.columns.map((column) => column.name),
    rows: current.rows
  });
}

function openTableDrawer(): void {
  tableDrawerOpen.value = true;
  if (!structureData.value) {
    refreshStructure();
  }
}

function refreshStructure(): void {
  structureLoading.value = true;
  props.vscode.postMessage({
    type: 'getTableStructure',
    panelId: props.panelId
  });
}

function replyDestructiveConfirm(approved: boolean): void {
  if (!confirmRequest.value) return;
  const requestId = confirmRequest.value.requestId;
  confirmRequest.value = null;
  props.vscode.postMessage({
    type: 'confirmDestructive',
    panelId: props.panelId,
    requestId,
    approved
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
    if (visibleColumns.value.length === 0) {
      visibleColumns.value = result.value.columns.map((c) => c.name);
    }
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
    sqlLoading.value = false;
    errorMessage.value = '';
  });

  props.bridge.on('customSqlResult', (payload) => {
    const msg = payload as { panelId?: string; requestId?: unknown; result?: DbxGridResult };
    if (msg.panelId !== props.panelId || !msg.result || isStaleResponse(msg.requestId)) return;
    sqlLoading.value = false;
    result.value = mapResult(msg.result);
    isCustomQuery.value = true;
    visibleColumns.value = result.value.columns.map((c) => c.name);
    tableMeta.value = {
      editable: false,
      primaryKeyColumns: [],
      readOnlyColumns: [],
      reason: t('tableData.readOnlyCustom')
    };
    loading.value = false;
    errorMessage.value = '';
  });

  props.bridge.on('requestConfirm', (payload) => {
    const msg = payload as {
      panelId?: string;
      requestId: string;
      sql: string;
      reason?: string;
      findings?: Array<{ statement?: unknown; reason?: unknown }>;
    };
    if (msg.panelId !== props.panelId) return;
    sqlLoading.value = false;
    // TASK-SQL-05: list every flagged statement with its reason.
    const findings = Array.isArray(msg.findings)
      ? msg.findings
          .filter((finding) => finding && typeof finding === 'object')
          .map((finding) => ({
            statement: String(finding.statement ?? ''),
            reason: String(finding.reason ?? '')
          }))
      : undefined;
    confirmRequest.value = {
      requestId: msg.requestId,
      sql: msg.sql,
      reason: msg.reason,
      findings: findings && findings.length > 0 ? findings : undefined
    };
  });

  props.bridge.on('structureResult', (payload) => {
    const msg = payload as { panelId?: string; structure?: TableStructure };
    if (msg.panelId !== props.panelId || !msg.structure) return;
    structureLoading.value = false;
    structureData.value = msg.structure;
  });

  props.bridge.on('structureError', (payload) => {
    const msg = payload as { panelId?: string; message?: string };
    if (msg.panelId !== props.panelId) return;
    structureLoading.value = false;
    showToast(String(msg.message ?? t('tableData.loadStructureFailed')));
  });

  props.bridge.on('queryError', (payload) => {
    const msg = payload as { panelId?: string; requestId?: unknown; message?: string };
    if (msg.panelId !== props.panelId || isStaleResponse(msg.requestId)) return;
    loading.value = false;
    sqlLoading.value = false;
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
    showToast(String(msg.message ?? t('tableData.commitFailed')));
  });

  props.bridge.on('pageResult', (payload) => {
    const msg = payload as {
      panelId?: string;
      requestId?: unknown;
      result?: DbxGridResult;
      tableMeta?: {
        editable?: boolean;
        primaryKeyColumns?: string[];
        readOnlyColumns?: string[];
        reason?: string;
      };
    };
    if (msg.panelId !== props.panelId || !msg.result || isStaleResponse(msg.requestId)) return;
    result.value = mapResult(msg.result);
    if (msg.tableMeta && !isCustomQuery.value) {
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
      <span class="dbx-badge-table">{{ t('tableData.badge') }}</span>
      <span class="dbx-chip">{{ tableName }}</span>
      <span class="dbx-chip dbx-chip-muted">
        <template v-if="locationPrefix">{{ locationPrefix }}@</template>{{ connectionLabel }}
      </span>
      <span class="dbx-chip dbx-chip-muted">{{ t('tableData.fieldsCount', { count: fieldCount }) }}</span>
      <span v-if="tableMeta.reason" class="dbx-chip dbx-chip-muted">{{ tableMeta.reason }}</span>
      <span class="header-spacer" />

      <!-- SQL Console Toggle Button -->
      <button
        type="button"
        class="dbx-btn"
        :class="{ 'dbx-btn-primary': showSqlConsole }"
        :title="t('tableData.sqlConsoleToggle')"
        @click="showSqlConsole = !showSqlConsole"
      >
        <Terminal :size="12" />
        SQL
      </button>

      <!-- Column Filter Button with Popover -->
      <div class="popover-wrapper">
        <button
          type="button"
          class="dbx-btn"
          :class="{ active: columnFilterOpen }"
          :title="t('tableData.columnFilterTitle')"
          @click="columnFilterOpen = !columnFilterOpen"
        >
          <Filter :size="12" />
          {{ t('tableData.columnFilter') }}
          <span v-if="visibleColumns.length && visibleColumns.length < fieldCount" class="count-badge">
            {{ visibleColumns.length }}/{{ fieldCount }}
          </span>
        </button>
        <ColumnFilterPopover
          v-if="columnFilterOpen"
          :columns="result?.columns ?? []"
          :visible-columns="visibleColumns.length ? visibleColumns : (result?.columns.map(c => c.name) ?? [])"
          :primary-key-columns="tableMeta.primaryKeyColumns"
          @update:visible-columns="visibleColumns = $event"
          @close="columnFilterOpen = false"
        />
      </div>

      <!-- Table Property Button with Drawer -->
      <button
        type="button"
        class="dbx-btn"
        :class="{ active: tableDrawerOpen }"
        :title="t('tableData.tablePropertiesTitle')"
        @click="openTableDrawer"
      >
        {{ t('tableData.tableProperties') }}
      </button>
    </header>

    <!-- Collapsible Embedded SQL Console -->
    <SqlConsole
      v-if="showSqlConsole"
      v-model="sqlText"
      :loading="sqlLoading"
      :table-name="tableName"
      :columns="result?.columns ?? []"
      @execute="handleExecuteSql"
      @close="showSqlConsole = false"
    />

    <!-- Main Data Grid -->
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
      :visible-column-names="visibleColumns.length ? visibleColumns : undefined"
      :initial-where="currentWhere"
      :initial-order-by="currentOrderBy"
      context="table"
      @reload="handleReload"
      @fetch-page="handleFetchPage"
      @commit="handleCommit"
      @export-results="handleExportResults"
      @update:where="currentWhere = $event; updateBaseSql()"
      @update:order-by="currentOrderBy = $event; updateBaseSql()"
    />

    <!-- Slide-over Table Property Drawer -->
    <TablePropertyDrawer
      :open="tableDrawerOpen"
      :table-name="tableName"
      :database="database"
      :schema="schema"
      :structure="structureData"
      :loading="structureLoading"
      @close="tableDrawerOpen = false"
      @refresh="refreshStructure"
    />

    <!-- Operation Failed Toast Modal -->
    <div v-if="toastMessage" class="table-data-toast-overlay" @click="dismissToast">
      <div class="table-data-toast" role="alert" @click.stop>
        <p class="table-data-toast-title">{{ t('tableData.opFailed') }}</p>
        <p class="table-data-toast-message">{{ toastMessage }}</p>
        <button type="button" class="dbx-btn dbx-btn-primary" @click="dismissToast">{{ t('tableData.ok') }}</button>
      </div>
    </div>

    <!-- Destructive SQL Confirmation Modal -->
    <div v-if="confirmRequest" class="table-data-toast-overlay">
      <div class="table-data-toast confirm-dialog" role="dialog" @click.stop>
        <div class="confirm-header">
          <AlertTriangle :size="18" class="warn-icon" />
          <p class="table-data-toast-title">{{ t('tableData.destructiveTitle') }}</p>
        </div>
        <p class="confirm-desc">
          {{ confirmRequest.reason || t('queryWorkspace.confirmDesc') }}
        </p>
        <ul v-if="confirmRequest.findings" class="confirm-findings">
          <li v-for="(finding, index) in confirmRequest.findings" :key="index">
            <span class="confirm-finding-reason">{{ finding.reason }}</span>
            <code class="confirm-finding-sql">{{ finding.statement }}</code>
          </li>
        </ul>
        <pre v-else class="confirm-sql"><code>{{ confirmRequest.sql }}</code></pre>
        <div class="confirm-actions">
          <button type="button" class="dbx-btn" @click="replyDestructiveConfirm(false)">{{ t('queryWorkspace.cancel') }}</button>
          <button type="button" class="dbx-btn dbx-btn-danger" @click="replyDestructiveConfirm(true)">
            {{ t('tableData.destructiveConfirm') }}
          </button>
        </div>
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

.popover-wrapper {
  position: relative;
}

.count-badge {
  background: var(--primary, #3b82f6);
  color: #fff;
  border-radius: 999px;
  padding: 0 5px;
  font-size: 10px;
  margin-left: 4px;
}

.table-data-grid {
  flex: 1;
  min-height: 0;
}

.table-data-toast-overlay {
  position: fixed;
  inset: 0;
  z-index: 250;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.45);
  padding: 16px;
}

.table-data-toast {
  width: min(460px, calc(100vw - 32px));
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--vscode-editor-background, var(--background));
  color: var(--foreground);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
  padding: 16px;
  display: grid;
  gap: 12px;
}

.confirm-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.warn-icon {
  color: #f59e0b;
}

.table-data-toast-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.confirm-desc {
  margin: 0;
  font-size: 12px;
  opacity: 0.85;
  line-height: 1.5;
}

.confirm-sql {
  margin: 0;
  padding: 8px 10px;
  background: var(--muted);
  border-radius: 4px;
  border: 1px solid var(--border);
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 11px;
  max-height: 120px;
  overflow-y: auto;
  white-space: pre-wrap;
}

.confirm-findings {
  margin: 0;
  padding: 0 0 0 18px;
  display: grid;
  gap: 6px;
  max-height: 160px;
  overflow-y: auto;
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
  padding: 4px 6px;
  background: var(--muted);
  border-radius: 4px;
  border: 1px solid var(--border);
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.dbx-btn-danger {
  background: var(--destructive, #ef4444);
  color: #fff;
  border-color: var(--destructive, #ef4444);
}

.dbx-btn-danger:hover {
  background: color-mix(in srgb, var(--destructive, #ef4444) 85%, black);
}

.table-data-toast-message {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
  color: var(--destructive, #ef4444);
}
</style>
