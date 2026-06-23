<script setup lang="ts">
import { computed } from 'vue';
import type { QueryWorkspaceResult } from '../../stores/queryWorkspace';

const props = defineProps<{
  result: QueryWorkspaceResult | null;
  loading: boolean;
  errorMessage: string;
}>();

const visibleColumns = computed(() => props.result?.columns ?? []);
const visibleRows = computed(() => props.result?.rows ?? []);

function formatCellValue(row: Record<string, unknown>, columnName: string): string {
  const value = row[columnName];
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}
</script>

<template>
  <section class="dbx-grid dbx-surface dbx-border">
    <div v-if="loading" class="dbx-grid-empty">Running query...</div>
    <div v-else-if="errorMessage" class="dbx-grid-empty error">{{ errorMessage }}</div>
    <div v-else-if="!result || visibleColumns.length === 0" class="dbx-grid-empty">No result yet.</div>
    <div v-else class="dbx-grid-scroll">
      <table>
        <thead>
          <tr>
            <th v-for="column in visibleColumns" :key="column.name">
              {{ column.name }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, rowIndex) in visibleRows" :key="rowIndex">
            <td v-for="column in visibleColumns" :key="`${rowIndex}-${column.name}`">
              {{ formatCellValue(row, column.name) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.dbx-grid {
  height: 100%;
  border-top: 1px solid var(--atdb-border);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.dbx-grid-scroll {
  overflow: auto;
  min-height: 0;
  height: 100%;
}

table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

th,
td {
  border-right: 1px solid var(--atdb-border);
  border-bottom: 1px solid var(--atdb-border);
  padding: 6px 8px;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--atdb-header-bg, var(--atdb-bg));
  font-weight: 600;
}

tbody tr:nth-child(even) td {
  background: var(--atdb-row-alt, transparent);
}

.dbx-grid-empty {
  padding: 14px;
  font-size: 12px;
  opacity: 0.85;
}

.dbx-grid-empty.error {
  color: var(--vscode-testing-iconFailed, var(--atdb-fg));
}
</style>
