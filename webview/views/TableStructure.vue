<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  Columns,
  Key,
  Link2,
  FileCode,
  RefreshCcw,
  Copy,
  Check,
  Search,
  X,
  AlertTriangle,
  Info
} from '@lucide/vue';
import { t } from '../i18n';
import type { TableStructure } from '../../src/db/types';
import '../theme/ide-variables.css';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

interface BridgeApi {
  on(type: string, handler: (payload: unknown) => void): () => void;
}

type TabKey = 'columns' | 'indexes' | 'foreignKeys' | 'ddl';

const props = defineProps<{
  vscode: VsCodeApi;
  bridge: BridgeApi;
  panelId: string;
  database: string;
  table: string;
  schema?: string;
  driver?: string;
  connectionLabel?: string;
}>();

const displayTableName = computed(() =>
  props.schema && props.schema !== 'public' ? `${props.schema}.${props.table}` : props.table
);

const activeTab = ref<TabKey>('columns');
const loading = ref(true);
const errorMessage = ref('');
const filterText = ref('');
const copiedDdl = ref(false);

const structure = ref<TableStructure>({
  columns: [],
  indexes: [],
  foreignKeys: [],
  primaryKeyColumns: []
});

const columnCount = computed(() => structure.value.columns?.length ?? 0);
const indexCount = computed(() => structure.value.indexes?.length ?? 0);
const fkCount = computed(() => structure.value.foreignKeys?.length ?? 0);

const hasDdlOrMeta = computed(() => {
  return Boolean(structure.value.ddl || structure.value.tableDetails);
});

const filteredColumns = computed(() => {
  const query = filterText.value.trim().toLowerCase();
  if (!query) return structure.value.columns ?? [];
  return (structure.value.columns ?? []).filter((col) => {
    return (
      col.name.toLowerCase().includes(query) ||
      col.dataType.toLowerCase().includes(query) ||
      (col.comment && col.comment.toLowerCase().includes(query)) ||
      (col.defaultValue && String(col.defaultValue).toLowerCase().includes(query))
    );
  });
});

const filteredIndexes = computed(() => {
  const query = filterText.value.trim().toLowerCase();
  if (!query) return structure.value.indexes ?? [];
  return (structure.value.indexes ?? []).filter((idx) => {
    return (
      idx.name.toLowerCase().includes(query) ||
      idx.columns.some((c) => c.toLowerCase().includes(query))
    );
  });
});

const filteredForeignKeys = computed(() => {
  const query = filterText.value.trim().toLowerCase();
  if (!query) return structure.value.foreignKeys ?? [];
  return (structure.value.foreignKeys ?? []).filter((fk) => {
    return (
      fk.name.toLowerCase().includes(query) ||
      fk.columns.some((c) => c.toLowerCase().includes(query)) ||
      fk.referencedTable.toLowerCase().includes(query) ||
      fk.referencedColumns.some((c) => c.toLowerCase().includes(query))
    );
  });
});

function isPrimaryKey(colName: string): boolean {
  return Boolean(structure.value.primaryKeyColumns?.includes(colName));
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

async function copyDdl(): Promise<void> {
  const ddl = structure.value.ddl;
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

const unsubscribeStructure = props.bridge.on('structureResult', (message) => {
  const payload = (message ?? {}) as {
    database?: string;
    table?: string;
    structure?: TableStructure;
    error?: string;
  };

  if (payload.error) {
    loading.value = false;
    errorMessage.value = String(payload.error);
    return;
  }

  if (!payload.structure) {
    return;
  }

  loading.value = false;
  errorMessage.value = '';
  structure.value = payload.structure;
});

function requestStructure(): void {
  loading.value = true;
  errorMessage.value = '';
  props.vscode.postMessage({
    type: 'getTableStructure',
    panelId: props.panelId
  });
}

onMounted(() => {
  requestStructure();
});

onBeforeUnmount(() => {
  unsubscribeStructure();
});
</script>

<template>
  <div class="table-structure-root">
    <!-- Top Header Toolbar -->
    <header class="structure-header">
      <div class="header-left">
        <span class="dbx-badge-table">{{ t('tableStructure.badge') }}</span>
        <span class="dbx-chip table-name" :title="displayTableName">{{ displayTableName }}</span>
        <span class="dbx-chip dbx-chip-muted" :title="database">
          {{ database }}<template v-if="connectionLabel"> @ {{ connectionLabel }}</template>
        </span>
        <span v-if="driver" class="dbx-chip dbx-chip-driver">
          {{ driver.toUpperCase() }}
        </span>
        <span class="dbx-chip dbx-chip-muted">
          {{ t('tableStructure.fields', { count: columnCount }) }}
        </span>
        <span v-if="indexCount > 0" class="dbx-chip dbx-chip-muted">
          {{ t('tableStructure.indexesCount', { count: indexCount }) }}
        </span>
      </div>

      <div class="header-right">
        <!-- Search Filter Input -->
        <div class="search-box">
          <Search :size="12" class="search-icon" />
          <input
            v-model="filterText"
            type="text"
            class="search-input"
            :placeholder="t('tableStructure.filterPlaceholder')"
          />
          <button
            v-if="filterText"
            type="button"
            class="clear-search-btn"
            :title="t('tableStructure.clearSearch')"
            @click="filterText = ''"
          >
            <X :size="12" />
          </button>
        </div>

        <!-- Copy DDL Button (if DDL available) -->
        <button
          v-if="structure.ddl"
          type="button"
          class="dbx-btn"
          :title="t('tableStructure.copyDdl')"
          @click="copyDdl"
        >
          <component :is="copiedDdl ? Check : Copy" :size="12" />
          {{ copiedDdl ? t('tableStructure.copied') : t('tableStructure.copyDdl') }}
        </button>

        <!-- Refresh Button -->
        <button
          type="button"
          class="dbx-btn"
          :disabled="loading"
          :title="t('tableStructure.refresh')"
          @click="requestStructure"
        >
          <RefreshCcw :size="12" :class="{ 'spin-icon': loading }" />
          {{ loading ? t('tableStructure.loading') : t('tableStructure.refresh') }}
        </button>
      </div>
    </header>

    <!-- Tab Navigation Bar -->
    <nav class="structure-tabs">
      <button
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === 'columns' }"
        @click="activeTab = 'columns'"
      >
        <Columns :size="13" />
        <span>{{ t('tableStructure.columnsTab') }}</span>
        <span class="tab-badge">{{ columnCount }}</span>
      </button>

      <button
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === 'indexes' }"
        @click="activeTab = 'indexes'"
      >
        <Key :size="13" />
        <span>{{ t('tableStructure.indexesTab') }}</span>
        <span class="tab-badge">{{ indexCount }}</span>
      </button>

      <button
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === 'foreignKeys' }"
        @click="activeTab = 'foreignKeys'"
      >
        <Link2 :size="13" />
        <span>{{ t('tableStructure.foreignKeysTab') }}</span>
        <span class="tab-badge">{{ fkCount }}</span>
      </button>

      <button
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === 'ddl' }"
        @click="activeTab = 'ddl'"
      >
        <FileCode :size="13" />
        <span>{{ t('tableStructure.ddlTab') }}</span>
      </button>
    </nav>

    <!-- Main Body Content Area -->
    <main class="structure-body">
      <!-- Loading State -->
      <div v-if="loading" class="loading-state">
        <RefreshCcw :size="24" class="spin-icon" />
        <span>{{ t('tableStructure.loading') }}</span>
      </div>

      <!-- Error Banner -->
      <div v-else-if="errorMessage" class="error-banner">
        <AlertTriangle :size="16" class="error-icon" />
        <div class="error-text">
          <strong>{{ t('tableStructure.loadFailed') }}</strong> {{ errorMessage }}
        </div>
        <button type="button" class="dbx-btn" @click="requestStructure">{{ t('tableStructure.retry') }}</button>
      </div>

      <!-- Tab Contents -->
      <template v-else>
        <!-- Columns Tab -->
        <section v-if="activeTab === 'columns'" class="tab-content">
          <div v-if="filterText && filteredColumns.length !== columnCount" class="filter-hint">
            <span>{{ t('tableStructure.foundColumns', { count: filteredColumns.length, total: columnCount }) }}</span>
            <button type="button" class="link-btn" @click="filterText = ''">{{ t('tableStructure.clearSearch') }}</button>
          </div>

          <div class="table-container">
            <table class="struct-table">
              <thead>
                <tr>
                  <th class="col-num">#</th>
                  <th class="col-name">{{ t('tableStructure.columnName') }}</th>
                  <th class="col-type">{{ t('tableStructure.dataType') }}</th>
                  <th class="col-key">{{ t('tableStructure.key') }}</th>
                  <th class="col-null">{{ t('tableStructure.nullable') }}</th>
                  <th class="col-default">{{ t('tableStructure.defaultValue') }}</th>
                  <th class="col-comment">{{ t('tableStructure.comment') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(col, index) in filteredColumns"
                  :key="col.name"
                  :class="{ 'pk-row': isPrimaryKey(col.name) }"
                >
                  <td class="col-num">{{ index + 1 }}</td>
                  <td class="col-name">
                    <div class="name-wrapper">
                      <Key
                        v-if="isPrimaryKey(col.name)"
                        :size="12"
                        class="pk-icon"
                        title="Primary Key"
                      />
                      <span class="col-name-text">{{ col.name }}</span>
                    </div>
                  </td>
                  <td class="col-type">
                    <span class="type-badge">{{ col.dataType }}</span>
                  </td>
                  <td class="col-key">
                    <span v-if="isPrimaryKey(col.name)" class="badge-pk">PRI</span>
                    <span v-else class="text-muted">—</span>
                  </td>
                  <td class="col-null">
                    <span v-if="!col.nullable" class="badge-not-null">NO</span>
                    <span v-else class="badge-nullable">YES</span>
                  </td>
                  <td class="col-default">
                    <span :class="{ 'default-val': col.defaultValue, 'text-muted': !col.defaultValue }">
                      {{ col.defaultValue ?? '—' }}
                    </span>
                  </td>
                  <td class="col-comment">
                    <span :class="{ 'comment-text': col.comment, 'text-muted': !col.comment }">
                      {{ col.comment || '—' }}
                    </span>
                  </td>
                </tr>
                <tr v-if="filteredColumns.length === 0">
                  <td colspan="7" class="empty-state">
                    <Info :size="16" />
                    <span>{{ t('tableStructure.noColumns') }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Indexes Tab -->
        <section v-else-if="activeTab === 'indexes'" class="tab-content">
          <div v-if="filterText && filteredIndexes.length !== indexCount" class="filter-hint">
            <span>{{ t('tableStructure.foundIndexes', { count: filteredIndexes.length, total: indexCount }) }}</span>
            <button type="button" class="link-btn" @click="filterText = ''">{{ t('tableStructure.clearSearch') }}</button>
          </div>

          <div class="table-container">
            <table class="struct-table">
              <thead>
                <tr>
                  <th class="col-num">#</th>
                  <th>{{ t('tableStructure.indexName') }}</th>
                  <th>{{ t('tableStructure.indexedColumns') }}</th>
                  <th>{{ t('tableStructure.unique') }}</th>
                  <th>{{ t('tableStructure.primary') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(idx, index) in filteredIndexes"
                  :key="idx.name"
                  :class="{ 'pk-row': idx.primary || idx.name === 'PRIMARY' }"
                >
                  <td class="col-num">{{ index + 1 }}</td>
                  <td class="idx-name-cell">
                    <div class="name-wrapper">
                      <Key
                        v-if="idx.primary || idx.name === 'PRIMARY'"
                        :size="12"
                        class="pk-icon"
                      />
                      <span
                        class="idx-name"
                        :class="{ 'pk-badge': idx.primary || idx.name === 'PRIMARY' }"
                      >
                        {{ idx.name }}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div class="pill-list">
                      <span v-for="c in idx.columns" :key="c" class="column-pill">
                        {{ c }}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span v-if="idx.unique" class="badge-unique">UNIQUE</span>
                    <span v-else class="badge-normal">NORMAL</span>
                  </td>
                  <td>
                    <span v-if="idx.primary || idx.name === 'PRIMARY'" class="badge-pk">PRIMARY</span>
                    <span v-else class="text-muted">NO</span>
                  </td>
                </tr>
                <tr v-if="filteredIndexes.length === 0">
                  <td colspan="5" class="empty-state">
                    <Info :size="16" />
                    <span>{{ t('tableStructure.noIndexes') }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Foreign Keys Tab -->
        <section v-else-if="activeTab === 'foreignKeys'" class="tab-content">
          <div v-if="filterText && filteredForeignKeys.length !== fkCount" class="filter-hint">
            <span>{{ t('tableStructure.foundForeignKeys', { count: filteredForeignKeys.length, total: fkCount }) }}</span>
            <button type="button" class="link-btn" @click="filterText = ''">{{ t('tableStructure.clearSearch') }}</button>
          </div>

          <div class="table-container">
            <table class="struct-table">
              <thead>
                <tr>
                  <th class="col-num">#</th>
                  <th>{{ t('tableStructure.fkConstraintName') }}</th>
                  <th>{{ t('tableStructure.localColumns') }}</th>
                  <th>{{ t('tableStructure.referencedTable') }}</th>
                  <th>{{ t('tableStructure.referencedColumns') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(fk, index) in filteredForeignKeys" :key="fk.name">
                  <td class="col-num">{{ index + 1 }}</td>
                  <td class="col-name-text">{{ fk.name }}</td>
                  <td>
                    <div class="pill-list">
                      <span v-for="c in fk.columns" :key="c" class="column-pill">
                        {{ c }}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span class="ref-table-pill">{{ fk.referencedTable }}</span>
                  </td>
                  <td>
                    <div class="pill-list">
                      <span v-for="rc in fk.referencedColumns" :key="rc" class="column-pill">
                        {{ rc }}
                      </span>
                    </div>
                  </td>
                </tr>
                <tr v-if="filteredForeignKeys.length === 0">
                  <td colspan="5" class="empty-state">
                    <Info :size="16" />
                    <span>{{ t('tableStructure.noForeignKeys') }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Overview & DDL Tab -->
        <section v-else class="tab-content ddl-tab-content">
          <!-- Metadata Grid Cards -->
          <div v-if="structure.tableDetails" class="section-card">
            <h3 class="section-title">
              <Info :size="14" />
              {{ t('tableStructure.basicMetadata') }}
            </h3>
            <div class="meta-grid">
              <div class="meta-item">
                <span class="meta-label">{{ t('tableStructure.engine') }}</span>
                <span class="meta-value">{{ structure.tableDetails.engine ?? '—' }}</span>
              </div>
              <div class="meta-item">
                <span class="meta-label">{{ t('tableStructure.estimatedRows') }}</span>
                <span class="meta-value">
                  {{ structure.tableDetails.tableRows !== undefined ? structure.tableDetails.tableRows.toLocaleString() : '—' }}
                </span>
              </div>
              <div class="meta-item">
                <span class="meta-label">{{ t('tableStructure.dataSize') }}</span>
                <span class="meta-value">{{ formatBytes(structure.tableDetails.dataLength) }}</span>
              </div>
              <div class="meta-item">
                <span class="meta-label">{{ t('tableStructure.indexSize') }}</span>
                <span class="meta-value">{{ formatBytes(structure.tableDetails.indexLength) }}</span>
              </div>
              <div class="meta-item">
                <span class="meta-label">{{ t('tableStructure.collation') }}</span>
                <span class="meta-value">{{ structure.tableDetails.collation ?? '—' }}</span>
              </div>
              <div class="meta-item">
                <span class="meta-label">{{ t('tableStructure.createTime') }}</span>
                <span class="meta-value">{{ structure.tableDetails.createTime ?? '—' }}</span>
              </div>
              <div v-if="structure.tableDetails.comment" class="meta-item full-width">
                <span class="meta-label">{{ t('tableStructure.tableComment') }}</span>
                <span class="meta-value">{{ structure.tableDetails.comment }}</span>
              </div>
            </div>
          </div>

          <!-- DDL SQL Block -->
          <div class="section-card">
            <div class="card-header-row">
              <h3 class="section-title">
                <FileCode :size="14" />
                {{ t('tableStructure.ddlStatement') }}
              </h3>
              <button
                v-if="structure.ddl"
                type="button"
                class="dbx-btn"
                @click="copyDdl"
              >
                <component :is="copiedDdl ? Check : Copy" :size="12" />
                {{ copiedDdl ? t('tableStructure.copied') : t('tableStructure.copyDdl') }}
              </button>
            </div>
            <pre v-if="structure.ddl" class="ddl-block"><code>{{ structure.ddl }}</code></pre>
            <div v-else class="empty-state">
              <Info :size="16" />
              <span>{{ t('tableStructure.emptyDdl') }}</span>
            </div>
          </div>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.table-structure-root {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100%;
  overflow: hidden;
  background: var(--background, var(--atdb-bg, #ffffff));
  color: var(--foreground, var(--atdb-fg, #1e1e1e));
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
  font-size: var(--vscode-font-size, 13px);
}

/* Header Toolbar */
.structure-header {
  height: 40px;
  min-height: 40px;
  max-height: 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 16px;
  border-bottom: 1px solid var(--border, var(--atdb-border, #e5e5e5));
  background: var(--atdb-header-bg, var(--background, #ffffff));
  gap: 12px;
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  flex-shrink: 1;
}

.table-name {
  font-weight: 600;
  font-family: var(--font-mono, monospace);
  color: var(--foreground);
}

.dbx-chip-driver {
  font-weight: 600;
  font-size: 10px;
  padding: 1px 6px;
  color: var(--primary, #0078d4);
  background: color-mix(in srgb, var(--primary, #0078d4) 10%, transparent);
  border-color: color-mix(in srgb, var(--primary, #0078d4) 25%, var(--border));
}

.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* Search Box */
.search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 7px;
  color: var(--muted-foreground, #717171);
  pointer-events: none;
}

.search-input {
  height: 24px;
  width: 200px;
  padding: 0 24px 0 24px;
  border: 1px solid var(--border, var(--atdb-border, #e5e5e5));
  border-radius: 4px;
  background: var(--secondary, var(--atdb-input-bg, #f3f3f3));
  color: var(--foreground, var(--atdb-input-fg, #1e1e1e));
  font-size: 12px;
  outline: none;
  transition: width 0.2s ease, border-color 0.2s ease;
}

.search-input:focus {
  width: 260px;
  border-color: var(--ring, #0078d4);
}

.clear-search-btn {
  position: absolute;
  right: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  color: var(--muted-foreground);
  cursor: pointer;
  padding: 2px;
  border-radius: 2px;
}

.clear-search-btn:hover {
  color: var(--foreground);
}

/* Tabs Bar */
.structure-tabs {
  height: 38px;
  min-height: 38px;
  max-height: 38px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 16px;
  border-bottom: 1px solid var(--border, var(--atdb-border, #e5e5e5));
  background: color-mix(in srgb, var(--muted, #f5f5f5) 35%, var(--background));
  flex-shrink: 0;
  overflow-x: auto;
}

.tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--muted-foreground, #717171);
  font-size: 12px;
  font-weight: 400;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s ease;
}

.tab-btn:hover {
  background: var(--muted, #f5f5f5);
  color: var(--foreground, #1e1e1e);
}

.tab-btn.active {
  background: var(--background, #ffffff);
  border-color: var(--border, #e5e5e5);
  color: var(--foreground, #1e1e1e);
  font-weight: 500;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}

.tab-badge {
  min-width: 18px;
  height: 16px;
  line-height: 16px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--muted-foreground) 18%, transparent);
  color: var(--foreground);
  font-size: 10px;
  text-align: center;
  padding: 0 5px;
}

.tab-btn.active .tab-badge {
  background: color-mix(in srgb, var(--primary, #0078d4) 15%, transparent);
  color: var(--primary, #0078d4);
  font-weight: 600;
}

/* Main Body */
.structure-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.tab-content {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
}

.ddl-tab-content {
  gap: 16px;
}

/* Filter Hint */
.filter-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--muted-foreground);
  padding: 0 2px;
}

.link-btn {
  background: none;
  border: none;
  color: var(--primary, #0078d4);
  cursor: pointer;
  padding: 0;
  font-size: 12px;
  text-decoration: underline;
}

/* Data Table Container */
.table-container {
  border: 1px solid var(--border, var(--atdb-border, #e5e5e5));
  border-radius: 6px;
  overflow-x: auto;
  background: var(--background);
}

.struct-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  text-align: left;
}

.struct-table th {
  background: color-mix(in srgb, var(--muted, #f5f5f5) 45%, var(--background));
  border-bottom: 1px solid var(--border, #e5e5e5);
  padding: 8px 12px;
  font-weight: 600;
  font-size: 11px;
  color: var(--muted-foreground, #717171);
  white-space: nowrap;
}

.struct-table td {
  padding: 7px 12px;
  border-bottom: 1px solid var(--border, #e5e5e5);
  vertical-align: middle;
}

.struct-table tbody tr:last-child td {
  border-bottom: none;
}

.struct-table tbody tr:hover {
  background: var(--atdb-row-alt, color-mix(in srgb, var(--muted) 20%, transparent));
}

.struct-table tbody tr.pk-row {
  background: color-mix(in srgb, #e5a00d 4%, transparent);
}

.col-num {
  width: 44px;
  text-align: center;
  color: var(--muted-foreground);
  font-size: 11px;
  font-family: var(--font-mono, monospace);
  opacity: 0.7;
}

.name-wrapper {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.col-name-text {
  font-family: var(--font-mono, monospace);
  font-weight: 600;
  color: var(--foreground);
}

.pk-icon {
  color: #e5a00d;
  flex-shrink: 0;
}

.pk-badge {
  color: #e5a00d;
  font-weight: 600;
}

.type-badge {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--foreground);
  opacity: 0.9;
}

.badge-pk {
  display: inline-block;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 700;
  background: color-mix(in srgb, #e5a00d 20%, transparent);
  color: #d97706;
  border: 1px solid color-mix(in srgb, #e5a00d 40%, transparent);
}

.badge-not-null {
  display: inline-block;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 600;
  background: color-mix(in srgb, #ef4444 12%, transparent);
  color: #dc2626;
}

.badge-nullable {
  display: inline-block;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 10px;
  color: var(--muted-foreground);
}

.badge-unique {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 600;
  background: color-mix(in srgb, #06b6d4 15%, transparent);
  color: #0891b2;
}

.badge-normal {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  color: var(--muted-foreground);
}

.default-val {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  background: color-mix(in srgb, var(--muted) 50%, transparent);
  padding: 1px 4px;
  border-radius: 3px;
}

.comment-text {
  color: var(--foreground);
  opacity: 0.85;
}

.text-muted {
  color: var(--muted-foreground);
  opacity: 0.6;
}

.pill-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.column-pill {
  display: inline-block;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--muted) 60%, transparent);
  border: 1px solid var(--border);
}

.ref-table-pill {
  display: inline-block;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--primary, #0078d4) 10%, transparent);
  color: var(--primary, #0078d4);
  border: 1px solid color-mix(in srgb, var(--primary, #0078d4) 25%, transparent);
}

/* Sections for Overview & DDL */
.section-card {
  border: 1px solid var(--border, #e5e5e5);
  border-radius: 6px;
  padding: 14px 16px;
  background: var(--background);
}

.card-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.section-title {
  margin: 0 0 12px 0;
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--foreground);
}

.card-header-row .section-title {
  margin: 0;
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px 16px;
}

.meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.meta-item.full-width {
  grid-column: 1 / -1;
}

.meta-label {
  font-size: 11px;
  color: var(--muted-foreground);
}

.meta-value {
  font-size: 12px;
  font-weight: 500;
  color: var(--foreground);
  word-break: break-all;
}

.ddl-block {
  margin: 0;
  padding: 12px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--muted) 25%, var(--background));
  border: 1px solid var(--border);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  line-height: 1.6;
  overflow-x: auto;
  max-height: 400px;
  white-space: pre-wrap;
  word-break: break-all;
}

/* Loading & Empty States */
.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 80px 0;
  color: var(--muted-foreground);
}

.empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 0;
  color: var(--muted-foreground);
  font-size: 12px;
}

.error-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: 6px;
  background: color-mix(in srgb, #ef4444 12%, transparent);
  border: 1px solid color-mix(in srgb, #ef4444 35%, transparent);
  color: #ef4444;
  font-size: 12px;
}

.error-icon {
  flex-shrink: 0;
}

.error-text {
  flex: 1;
}

.spin-icon {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
