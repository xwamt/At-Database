<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue';
import { X, RefreshCcw, Copy, Check, Database, Columns, Key, Link2, Info, FileCode } from '@lucide/vue';
import type { TableStructure } from '../../../src/db/types';
import { t } from '../../i18n';

const props = defineProps<{
  open: boolean;
  tableName: string;
  database: string;
  schema?: string;
  structure: TableStructure | null;
  loading?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  refresh: [];
}>();

type TabType = 'overview' | 'columns' | 'indexes' | 'foreignKeys';
const activeTab = ref<TabType>('overview');
const copiedDdl = ref(false);

const columnCount = computed(() => props.structure?.columns.length ?? 0);
const indexCount = computed(() => props.structure?.indexes.length ?? 0);
const fkCount = computed(() => props.structure?.foreignKeys.length ?? 0);

function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function copyDdl(): Promise<void> {
  const ddl = props.structure?.ddl;
  if (!ddl) return;
  try {
    await navigator.clipboard.writeText(ddl);
    copiedDdl.value = true;
    setTimeout(() => {
      copiedDdl.value = false;
    }, 2000);
  } catch {
    // ignore
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && props.open) {
    emit('close');
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div v-if="open" class="drawer-backdrop" @click="emit('close')">
    <aside class="drawer-panel dbx-surface" @click.stop>
      <header class="drawer-header">
        <div class="drawer-title-wrap">
          <Database :size="16" class="title-icon" />
          <div>
            <h2 class="drawer-title">{{ tableName }}</h2>
            <span class="drawer-subtitle">{{ database }}</span>
          </div>
        </div>
        <div class="drawer-actions">
          <button
            type="button"
            class="dbx-icon-btn"
            :title="t('propDrawer.refreshTitle')"
            :disabled="loading"
            @click="emit('refresh')"
          >
            <RefreshCcw :size="14" :class="{ 'spin-icon': loading }" />
          </button>
          <button
            type="button"
            class="dbx-icon-btn"
            :title="t('propDrawer.closeTitle')"
            @click="emit('close')"
          >
            <X :size="16" />
          </button>
        </div>
      </header>

      <nav class="drawer-tabs">
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'overview' }"
          @click="activeTab = 'overview'"
        >
          <Info :size="13" />
          {{ t('propDrawer.tabOverview') }}
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'columns' }"
          @click="activeTab = 'columns'"
        >
          <Columns :size="13" />
          {{ t('propDrawer.tabColumns', { count: columnCount }) }}
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'indexes' }"
          @click="activeTab = 'indexes'"
        >
          <Key :size="13" />
          {{ t('propDrawer.tabIndexes', { count: indexCount }) }}
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'foreignKeys' }"
          @click="activeTab = 'foreignKeys'"
        >
          <Link2 :size="13" />
          {{ t('propDrawer.tabForeignKeys', { count: fkCount }) }}
        </button>
      </nav>

      <main class="drawer-body">
        <div v-if="loading" class="loading-state">
          <RefreshCcw :size="20" class="spin-icon" />
          <span>{{ t('propDrawer.loading') }}</span>
        </div>

        <template v-else-if="structure">
          <!-- Overview & DDL Tab -->
          <div v-if="activeTab === 'overview'" class="tab-pane">
            <section class="section-card">
              <h3 class="card-title">{{ t('propDrawer.basicMeta') }}</h3>
              <div class="meta-grid">
                <div class="meta-item">
                  <span class="meta-label">{{ t('propDrawer.engine') }}</span>
                  <span class="meta-value">{{ structure.tableDetails?.engine ?? '—' }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ t('propDrawer.estimatedRows') }}</span>
                  <span class="meta-value">{{ structure.tableDetails?.tableRows?.toLocaleString() ?? '—' }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ t('propDrawer.dataSize') }}</span>
                  <span class="meta-value">{{ formatBytes(structure.tableDetails?.dataLength) }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ t('propDrawer.indexSize') }}</span>
                  <span class="meta-value">{{ formatBytes(structure.tableDetails?.indexLength) }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ t('propDrawer.collation') }}</span>
                  <span class="meta-value">{{ structure.tableDetails?.collation ?? '—' }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ t('propDrawer.createTime') }}</span>
                  <span class="meta-value">{{ structure.tableDetails?.createTime ?? '—' }}</span>
                </div>
                <div v-if="structure.tableDetails?.comment" class="meta-item full-width">
                  <span class="meta-label">{{ t('propDrawer.tableComment') }}</span>
                  <span class="meta-value">{{ structure.tableDetails.comment }}</span>
                </div>
              </div>
            </section>

            <section class="section-card">
              <div class="card-title-row">
                <h3 class="card-title">
                  <FileCode :size="14" />
                  {{ t('propDrawer.ddlStatement') }}
                </h3>
                <button
                  v-if="structure.ddl"
                  type="button"
                  class="dbx-btn dbx-btn-compact"
                  @click="copyDdl"
                >
                  <component :is="copiedDdl ? Check : Copy" :size="12" />
                  {{ copiedDdl ? t('propDrawer.copied') : t('propDrawer.copyDdl') }}
                </button>
              </div>
              <pre v-if="structure.ddl" class="ddl-block"><code>{{ structure.ddl }}</code></pre>
              <div v-else class="empty-hint">{{ t('propDrawer.emptyDdl') }}</div>
            </section>
          </div>

          <!-- Columns Tab -->
          <div v-else-if="activeTab === 'columns'" class="tab-pane">
            <table class="struct-table">
              <thead>
                <tr>
                  <th>{{ t('propDrawer.columnName') }}</th>
                  <th>{{ t('propDrawer.dataType') }}</th>
                  <th>{{ t('propDrawer.nullable') }}</th>
                  <th>{{ t('propDrawer.defaultValue') }}</th>
                  <th>{{ t('propDrawer.comment') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="col in structure.columns" :key="col.name">
                  <td class="col-name-cell">
                    <Key
                      v-if="structure.primaryKeyColumns?.includes(col.name)"
                      :size="12"
                      class="pk-icon"
                      :title="t('tableStructure.primary')"
                    />
                    <span>{{ col.name }}</span>
                  </td>
                  <td class="type-cell">{{ col.dataType }}</td>
                  <td>{{ col.nullable ? 'YES' : 'NO' }}</td>
                  <td class="default-cell">{{ col.defaultValue ?? '—' }}</td>
                  <td class="comment-cell">{{ col.comment || '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Indexes Tab -->
          <div v-else-if="activeTab === 'indexes'" class="tab-pane">
            <table class="struct-table">
              <thead>
                <tr>
                  <th>{{ t('propDrawer.indexName') }}</th>
                  <th>{{ t('propDrawer.indexedColumns') }}</th>
                  <th>{{ t('propDrawer.uniqueness') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="idx in structure.indexes" :key="idx.name">
                  <td class="idx-name-cell">
                    <span :class="{ 'pk-badge': idx.primary }">{{ idx.name }}</span>
                  </td>
                  <td>{{ idx.columns.join(', ') }}</td>
                  <td>{{ idx.unique ? 'UNIQUE' : 'NORMAL' }}</td>
                </tr>
                <tr v-if="structure.indexes.length === 0">
                  <td colspan="3" class="empty-hint">{{ t('propDrawer.noIndexes') }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Foreign Keys Tab -->
          <div v-else-if="activeTab === 'foreignKeys'" class="tab-pane">
            <table class="struct-table">
              <thead>
                <tr>
                  <th>{{ t('propDrawer.foreignKeyName') }}</th>
                  <th>{{ t('propDrawer.localColumns') }}</th>
                  <th>{{ t('propDrawer.refTableColumns') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="fk in structure.foreignKeys" :key="fk.name">
                  <td>{{ fk.name }}</td>
                  <td>{{ fk.columns.join(', ') }}</td>
                  <td>{{ fk.referencedTable }}({{ fk.referencedColumns.join(', ') }})</td>
                </tr>
                <tr v-if="structure.foreignKeys.length === 0">
                  <td colspan="3" class="empty-hint">{{ t('propDrawer.noForeignKeys') }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </main>
    </aside>
  </div>
</template>

<style scoped>
.drawer-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  z-index: 200;
  display: flex;
  justify-content: flex-end;
  animation: fadeIn 0.15s ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.drawer-panel {
  width: min(520px, 90vw);
  height: 100%;
  background: var(--vscode-editor-background, var(--background));
  border-left: 1px solid var(--border);
  box-shadow: -4px 0 24px rgba(0, 0, 0, 0.25);
  display: flex;
  flex-direction: column;
  animation: slideIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes slideIn {
  from { transform: translateX(100%); }
  to { transform: translateX(0); }
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.drawer-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
}

.title-icon {
  color: var(--primary, #3b82f6);
}

.drawer-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.2;
}

.drawer-subtitle {
  font-size: 11px;
  opacity: 0.65;
}

.drawer-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.drawer-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--muted) 30%, transparent);
  flex-shrink: 0;
  overflow-x: auto;
}

.tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--foreground);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.tab-btn:hover {
  background: var(--muted);
}

.tab-btn.active {
  background: var(--vscode-editor-background, var(--background));
  border-color: var(--border);
  font-weight: 500;
}

.drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}

.tab-pane {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.section-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  background: color-mix(in srgb, var(--muted) 15%, transparent);
}

.card-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.card-title {
  margin: 0 0 10px 0;
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 6px;
}

.meta-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 16px;
  font-size: 12px;
}

.meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.meta-item.full-width {
  grid-column: span 2;
}

.meta-label {
  font-size: 11px;
  opacity: 0.6;
}

.meta-value {
  font-weight: 500;
  word-break: break-all;
}

.ddl-block {
  margin: 0;
  padding: 10px;
  border-radius: 6px;
  background: var(--vscode-editor-background, #1e1e1e);
  border: 1px solid var(--border);
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 11px;
  line-height: 1.5;
  overflow-x: auto;
  max-height: 320px;
  white-space: pre-wrap;
  word-break: break-all;
}

.struct-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.struct-table th,
.struct-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
  text-align: left;
}

.struct-table th {
  font-size: 11px;
  opacity: 0.7;
  font-weight: 600;
  background: color-mix(in srgb, var(--muted) 40%, transparent);
}

.col-name-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--vscode-editor-font-family, monospace);
  font-weight: 500;
}

.pk-icon {
  color: #e5a00d;
}

.type-cell, .default-cell {
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 11px;
}

.comment-cell {
  opacity: 0.75;
}

.pk-badge {
  color: #e5a00d;
  font-weight: 600;
}

.empty-hint {
  text-align: center;
  padding: 24px;
  opacity: 0.6;
  font-size: 12px;
}

.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 60px 0;
  opacity: 0.7;
}

.spin-icon {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
