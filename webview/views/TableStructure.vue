<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { TableStructure } from '../../src/db/types';
import '../theme/ide-variables.css';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

interface BridgeApi {
  on(type: string, handler: (payload: unknown) => void): () => void;
}

type TabKey = 'columns' | 'indexes' | 'foreignKeys';

const props = defineProps<{
  vscode: VsCodeApi;
  bridge: BridgeApi;
  panelId: string;
  database: string;
  table: string;
}>();

const activeTab = ref<TabKey>('columns');
const loading = ref(true);
const errorMessage = ref('');
const structure = ref<TableStructure>({
  columns: [],
  indexes: [],
  foreignKeys: [],
  primaryKeyColumns: []
});

const tabs: Array<{ key: TabKey; label: string; count: () => number }> = [
  { key: 'columns', label: 'Columns', count: () => structure.value.columns.length },
  { key: 'indexes', label: 'Indexes', count: () => structure.value.indexes.length },
  { key: 'foreignKeys', label: 'Foreign Keys', count: () => structure.value.foreignKeys.length }
];

const subtitle = computed(() => `${props.database}.${props.table}`);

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
  <main class="table-structure dbx-surface">
    <header class="header dbx-border">
      <div>
        <h1>Table Structure</h1>
        <p>{{ subtitle }}</p>
      </div>
      <button class="dbx-button" type="button" :disabled="loading" @click="requestStructure">
        {{ loading ? 'Loading…' : 'Refresh' }}
      </button>
    </header>

    <nav class="tabs dbx-border">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        class="tab-button"
        :class="{ active: activeTab === tab.key }"
        @click="activeTab = tab.key"
      >
        <span>{{ tab.label }}</span>
        <span class="count">{{ tab.count() }}</span>
      </button>
    </nav>

    <section v-if="errorMessage" class="message error">
      {{ errorMessage }}
    </section>
    <section v-else-if="loading" class="message">
      Loading structure data…
    </section>

    <section v-else class="panel dbx-border">
      <table v-if="activeTab === 'columns'" class="structure-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Type</th>
            <th>Nullable</th>
            <th>Default</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="column in structure.columns" :key="column.name">
            <td>{{ column.name }}</td>
            <td>{{ column.dataType }}</td>
            <td>{{ column.nullable ? 'YES' : 'NO' }}</td>
            <td>{{ column.defaultValue ?? '—' }}</td>
          </tr>
          <tr v-if="structure.columns.length === 0">
            <td colspan="4" class="empty">No columns found.</td>
          </tr>
        </tbody>
      </table>

      <table v-else-if="activeTab === 'indexes'" class="structure-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Columns</th>
            <th>Unique</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="index in structure.indexes" :key="index.name">
            <td>{{ index.name }}</td>
            <td>{{ index.columns.join(', ') }}</td>
            <td>{{ index.unique ? 'YES' : 'NO' }}</td>
          </tr>
          <tr v-if="structure.indexes.length === 0">
            <td colspan="3" class="empty">No indexes found.</td>
          </tr>
        </tbody>
      </table>

      <table v-else class="structure-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Columns</th>
            <th>Referenced Table</th>
            <th>Referenced Columns</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="fk in structure.foreignKeys" :key="fk.name">
            <td>{{ fk.name }}</td>
            <td>{{ fk.columns.join(', ') }}</td>
            <td>{{ fk.referencedTable }}</td>
            <td>{{ fk.referencedColumns.join(', ') }}</td>
          </tr>
          <tr v-if="structure.foreignKeys.length === 0">
            <td colspan="4" class="empty">No foreign keys found.</td>
          </tr>
        </tbody>
      </table>
    </section>
  </main>
</template>

<style scoped>
.table-structure {
  min-height: 100vh;
  padding: 16px;
  display: grid;
  gap: 12px;
}

.header {
  border: 1px solid var(--atdb-border);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.header h1 {
  margin: 0;
  font-size: 16px;
}

.header p {
  margin: 4px 0 0;
  font-size: 12px;
  opacity: 0.8;
}

.tabs {
  border: 1px solid var(--atdb-border);
  border-radius: 10px;
  padding: 4px;
  display: flex;
  gap: 4px;
}

.tab-button {
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  padding: 8px 10px;
  cursor: pointer;
  display: inline-flex;
  gap: 8px;
  align-items: center;
}

.tab-button.active {
  border-color: var(--atdb-border);
  background: var(--atdb-row-alt);
}

.count {
  min-width: 20px;
  border-radius: 999px;
  background: var(--atdb-badge-bg);
  color: var(--atdb-badge-fg);
  font-size: 11px;
  text-align: center;
  padding: 0 6px;
}

.panel {
  border: 1px solid var(--atdb-border);
  border-radius: 10px;
  overflow: hidden;
}

.message {
  border: 1px solid var(--atdb-border);
  border-radius: 10px;
  padding: 12px;
}

.message.error {
  color: var(--vscode-testing-iconFailed, var(--atdb-fg));
}

.structure-table {
  width: 100%;
  border-collapse: collapse;
}

.structure-table th,
.structure-table td {
  border-bottom: 1px solid var(--atdb-border);
  padding: 8px 10px;
  text-align: left;
  vertical-align: top;
}

.structure-table tbody tr:nth-child(odd) {
  background: var(--atdb-row-alt);
}

.empty {
  text-align: center;
  opacity: 0.75;
}
</style>
