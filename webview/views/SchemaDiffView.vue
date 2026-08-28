<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../i18n';
import { useSchemaDiffStore, type TableDiff } from '../stores/schemaDiff';
import '../theme/ide-variables.css';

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
  sourceConn: string;
  sourceDb: string;
  targetConn: string;
  targetDb: string;
  driver: 'postgresql' | 'mysql';
}>();

const store = useSchemaDiffStore();
const activeView = ref<'diff' | 'sql'>('diff');
const copyFeedback = ref(false);

let unsubscribeResult: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;

const currentTableDiff = computed<TableDiff | undefined>(() => {
  return store.result?.tables.find((tbl) => tbl.tableName === store.selectedTable);
});

function runDiff(): void {
  store.loading = true;
  props.vscode.postMessage({
    type: 'runDiff',
    panelId: props.panelId
  });
}

function copyMigrationSql(): void {
  if (!store.result?.migrationSql) {
    return;
  }
  navigator.clipboard.writeText(store.result.migrationSql).then(() => {
    copyFeedback.value = true;
    setTimeout(() => {
      copyFeedback.value = false;
    }, 2000);
  });
}

function saveMigrationSql(): void {
  props.vscode.postMessage({ type: 'saveMigrationSql', panelId: props.panelId });
}

onMounted(() => {
  store.initialize({
    panelId: props.panelId,
    sourceDb: props.sourceDb,
    targetDb: props.targetDb,
    driver: props.driver
  });

  unsubscribeResult = props.bridge.on('diffResult', (message: any) => {
    const data = message?.result ?? message?.payload ?? message;
    const pid = message?.panelId ?? data?.panelId;
    if (
      (!pid || pid === props.panelId) &&
      (Array.isArray(data?.tables) || data?.sourceDatabase || data?.targetDatabase)
    ) {
      store.setDiffResult(data);
    }
  });

  unsubscribeError = props.bridge.on('diffError', (message: any) => {
    const data = message?.payload ?? message;
    const pid = message?.panelId ?? data?.panelId;
    if ((!pid || pid === props.panelId) && data?.message) {
      store.setError(String(data.message));
    }
  });
});

onBeforeUnmount(() => {
  unsubscribeResult?.();
  unsubscribeError?.();
});
</script>

<template>
  <main class="schema-diff-root dbx-surface">
    <!-- Header -->
    <header class="diff-header dbx-border">
      <div class="header-titles">
        <span class="diff-badge">{{ store.driver.toUpperCase() }}</span>
        <span class="db-tag src">{{ store.sourceDb }}</span>
        <span class="arrow">&rarr;</span>
        <span class="db-tag tgt">{{ store.targetDb }}</span>
      </div>

      <div class="view-switcher">
        <button
          class="nav-tab"
          :class="{ active: activeView === 'diff' }"
          @click="activeView = 'diff'"
        >
          {{ t('Structure Diff') }}
        </button>
        <button
          class="nav-tab"
          :class="{ active: activeView === 'sql' }"
          @click="activeView = 'sql'"
        >
          {{ t('schemaDiff.generateSql') }}
        </button>
      </div>

      <div class="header-spacer"></div>

      <button class="dbx-button" :disabled="store.loading" @click="runDiff">
        {{ store.loading ? t('Comparing...') : t('Refresh Diff') }}
      </button>
    </header>

    <!-- Error Banner -->
    <div v-if="store.error" class="error-banner">
      {{ store.error }}
    </div>

    <!-- Main Diff View -->
    <template v-if="activeView === 'diff'">
      <section class="diff-split">
        <!-- Tables List -->
        <aside class="tables-sidebar dbx-border">
          <div class="sidebar-header">
            <span>{{ t('Tables') }}</span>
            <span class="count-badge">{{ store.result?.tables.length ?? 0 }}</span>
          </div>
          <div class="tables-list">
            <button
              v-for="tbl in store.result?.tables"
              :key="tbl.tableName"
              class="table-item"
              :class="{ selected: store.selectedTable === tbl.tableName }"
              @click="store.selectedTable = tbl.tableName"
            >
              <span
                class="status-dot"
                :class="{
                  'dot-added': tbl.type === 'added',
                  'dot-removed': tbl.type === 'removed',
                  'dot-mod': tbl.type === 'modified',
                  'dot-same': tbl.type === 'unchanged'
                }"
              ></span>
              <span class="tbl-name">{{ tbl.tableName }}</span>
              <span class="status-text">{{ tbl.type }}</span>
            </button>
            <div v-if="!store.result?.tables.length && !store.loading" class="empty-list">
              {{ t('schemaDiff.noDiff') }}
            </div>
          </div>
        </aside>

        <!-- Table Details -->
        <section class="table-diff-content">
          <div v-if="currentTableDiff" class="table-diff-card">
            <header class="card-header dbx-border">
              <h3>{{ currentTableDiff.tableName }}</h3>
              <span class="type-pill" :class="currentTableDiff.type">{{ currentTableDiff.type }}</span>
            </header>

            <!-- Column Changes -->
            <div class="diff-section">
              <h4>{{ t('Columns') }}</h4>
              <table class="diff-table">
                <thead>
                  <tr>
                    <th>{{ t('Column') }}</th>
                    <th>{{ t('Status') }}</th>
                    <th>{{ t('Source') }} ({{ store.sourceDb }})</th>
                    <th>{{ t('Target') }} ({{ store.targetDb }})</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="col in currentTableDiff.columns" :key="col.name">
                    <td class="mono font-bold">{{ col.name }}</td>
                    <td>
                      <span class="status-pill" :class="col.type">{{ col.type }}</span>
                    </td>
                    <td class="mono">
                      {{ col.sourceType ? `${col.sourceType} ${col.sourceNullable ? 'NULL' : 'NOT NULL'}` : '-' }}
                    </td>
                    <td class="mono">
                      {{ col.targetType ? `${col.targetType} ${col.targetNullable ? 'NULL' : 'NOT NULL'}` : '-' }}
                    </td>
                  </tr>
                  <tr v-if="currentTableDiff.columns.length === 0">
                    <td colspan="4" class="empty-cell">{{ t('No column differences') }}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <!-- Migration SQL for table -->
            <div v-if="currentTableDiff.migrationSql.length" class="diff-section">
              <h4>{{ t('Table Migration DDL') }}</h4>
              <pre class="sql-preview"><code>{{ currentTableDiff.migrationSql.join('\n') }}</code></pre>
            </div>
          </div>

          <div v-else class="empty-selection">
            {{ t('Select a table from sidebar to inspect differences') }}
          </div>
        </section>
      </section>
    </template>

    <!-- SQL Script View -->
    <template v-else-if="activeView === 'sql'">
      <section class="sql-view-container">
        <header class="sql-toolbar dbx-border">
          <span>{{ t('Generated Forward Migration DDL') }}</span>
          <div class="header-spacer"></div>
          <button class="dbx-button" @click="copyMigrationSql">
            {{ copyFeedback ? t('Copied!') : t('schemaDiff.copySql') }}
          </button>
          <button class="dbx-button" :disabled="!store.result?.migrationSql" @click="saveMigrationSql">
            {{ t('schemaDiff.saveSql') }}
          </button>
        </header>
        <pre class="full-sql-editor"><code>{{ store.result?.migrationSql || '-- No migration needed' }}</code></pre>
      </section>
    </template>
  </main>
</template>

<style scoped>
.schema-diff-root {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
  box-sizing: border-box;
  overflow: hidden;
  background: var(--background);
  color: var(--foreground);
}

.diff-header {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 42px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 90%, transparent);
}

.header-titles {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-family: var(--font-mono);
}

.diff-badge {
  background: var(--accent);
  color: var(--accent-foreground);
  padding: 2px 6px;
  border-radius: 4px;
  font-weight: bold;
}

.db-tag {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--secondary);
}

.arrow {
  color: var(--muted-foreground);
}

.view-switcher {
  display: flex;
  gap: 4px;
  margin-left: 12px;
}

.nav-tab {
  background: transparent;
  border: none;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--muted-foreground);
  cursor: pointer;
  border-radius: 4px;
}

.nav-tab:hover {
  background: var(--accent);
  color: var(--foreground);
}

.nav-tab.active {
  background: var(--accent);
  color: var(--foreground);
  font-weight: 600;
}

.header-spacer {
  flex: 1;
}

.error-banner {
  padding: 8px 12px;
  background: color-mix(in srgb, var(--destructive) 15%, transparent);
  color: var(--destructive);
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}

.diff-split {
  display: grid;
  grid-template-columns: minmax(220px, 25%) minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}

.tables-sidebar {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border);
  background: var(--background);
}

.sidebar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  font-weight: 600;
}

.count-badge {
  background: var(--secondary);
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
}

.tables-list {
  flex: 1;
  overflow-y: auto;
}

.table-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  border: none;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  background: transparent;
  color: var(--foreground);
  padding: 6px 12px;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

.table-item:hover {
  background: var(--accent);
}

.table-item.selected {
  background: var(--vscode-list-activeSelectionBackground, var(--accent));
  color: var(--vscode-list-activeSelectionForeground, var(--accent-foreground));
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.dot-added { background: #1f8a65; }
.dot-removed { background: #cf2d56; }
.dot-mod { background: #c08532; }
.dot-same { background: var(--muted-foreground); }

.tbl-name {
  flex: 1;
  font-family: var(--font-mono);
}

.status-text {
  font-size: 10px;
  color: var(--muted-foreground);
}

.table-diff-content {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}

.table-diff-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}

.card-header h3 {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 16px;
}

.type-pill,
.status-pill {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  text-transform: uppercase;
  font-weight: bold;
}

.type-pill.added, .status-pill.added { background: color-mix(in srgb, #1f8a65 20%, transparent); color: #1f8a65; }
.type-pill.removed, .status-pill.removed { background: color-mix(in srgb, #cf2d56 20%, transparent); color: #cf2d56; }
.type-pill.modified, .status-pill.modified { background: color-mix(in srgb, #c08532 20%, transparent); color: #c08532; }

.diff-section h4 {
  margin: 0 0 8px;
  font-size: 13px;
}

.diff-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.diff-table th,
.diff-table td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  text-align: left;
}

.diff-table th {
  background: color-mix(in srgb, var(--background) 85%, transparent);
}

.mono { font-family: var(--font-mono); }
.font-bold { font-weight: 600; }

.sql-preview {
  background: var(--secondary);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 12px;
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-x: auto;
  white-space: pre-wrap;
}

.empty-cell,
.empty-selection,
.empty-list {
  text-align: center;
  padding: 24px;
  color: var(--muted-foreground);
  font-size: 12px;
}

.sql-view-container {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.sql-toolbar {
  display: flex;
  align-items: center;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 85%, transparent);
  font-size: 12px;
}

.full-sql-editor {
  flex: 1;
  margin: 0;
  padding: 16px;
  background: var(--secondary);
  color: var(--foreground);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow: auto;
}
</style>
