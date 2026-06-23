<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { QueryWorkspaceResult } from '../../stores/queryWorkspace';

const props = defineProps<{
  result: QueryWorkspaceResult | null;
  loading: boolean;
  errorMessage: string;
  resetToken: number;
  tableName: string;
  primaryKeyColumn: string;
}>();

const emit = defineEmits<{
  (
    event: 'fetch-page',
    payload: {
      offset: number;
      limit: number;
      sort?: { column: string; dir: 'asc' | 'desc' };
      filter?: { column: string; value: string };
    }
  ): void;
  (
    event: 'update-cell',
    payload: {
      requestId: string;
      rowIndex: number;
      table: string;
      pk: Record<string, unknown>;
      column: string;
      value: string;
    }
  ): void;
}>();

const visibleColumns = computed(() => props.result?.columns ?? []);
const totalCount = computed(() => props.result?.totalCount);
const localRows = ref<Record<string, unknown>[]>([]);

const offset = ref(0);
const limit = ref(50);
const sortColumn = ref('');
const sortDir = ref<'asc' | 'desc' | ''>('');
const filterColumn = ref('');
const filterValue = ref('');
const selectedCell = ref<{ rowIndex: number; column: string } | null>(null);
const editingCell = ref<{ rowIndex: number; column: string } | null>(null);
const editValue = ref('');

const currentPage = computed(() => Math.floor(offset.value / limit.value) + 1);
const totalPages = computed(() => {
  const count = totalCount.value;
  if (count === undefined || count <= 0) {
    return 1;
  }
  return Math.max(1, Math.ceil(count / limit.value));
});
const canGoPrev = computed(() => offset.value > 0 && !props.loading);
const canGoNext = computed(() => {
  if (props.loading) {
    return false;
  }
  if (totalCount.value !== undefined) {
    return offset.value + limit.value < totalCount.value;
  }
  return visibleRows.value.length >= limit.value && visibleRows.value.length > 0;
});
const editable = computed(() => Boolean(props.tableName && props.primaryKeyColumn));
const visibleRows = computed(() => localRows.value);

watch(
  () => props.result?.rows,
  (rows) => {
    localRows.value = Array.isArray(rows)
      ? rows.map((row) => ({ ...row }))
      : [];
  },
  { immediate: true }
);

watch(
  () => props.resetToken,
  () => {
    offset.value = 0;
    sortColumn.value = '';
    sortDir.value = '';
    filterColumn.value = '';
    filterValue.value = '';
    selectedCell.value = null;
    editingCell.value = null;
    editValue.value = '';
  }
);

watch(
  () => visibleColumns.value.map((column) => column.name),
  (columnNames) => {
    if (sortColumn.value && !columnNames.includes(sortColumn.value)) {
      sortColumn.value = '';
      sortDir.value = '';
    }
    if (filterColumn.value && !columnNames.includes(filterColumn.value)) {
      filterColumn.value = '';
    }
  }
);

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

function sortIndicator(columnName: string): string {
  if (sortColumn.value !== columnName) {
    return '';
  }
  return sortDir.value === 'asc' ? ' ▲' : ' ▼';
}

function toggleSort(columnName: string): void {
  if (sortColumn.value !== columnName) {
    sortColumn.value = columnName;
    sortDir.value = 'asc';
  } else if (sortDir.value === 'asc') {
    sortDir.value = 'desc';
  } else {
    sortColumn.value = '';
    sortDir.value = '';
  }
  offset.value = 0;
  requestPage();
}

function applyFilter(): void {
  offset.value = 0;
  requestPage();
}

function clearFilter(): void {
  filterValue.value = '';
  offset.value = 0;
  requestPage();
}

function goPrev(): void {
  if (!canGoPrev.value) {
    return;
  }
  offset.value = Math.max(0, offset.value - limit.value);
  requestPage();
}

function goNext(): void {
  if (!canGoNext.value) {
    return;
  }
  offset.value += limit.value;
  requestPage();
}

function onLimitChange(event: Event): void {
  const target = event.target as HTMLSelectElement;
  const nextLimit = Number(target.value);
  if (!Number.isInteger(nextLimit) || nextLimit <= 0) {
    return;
  }
  limit.value = nextLimit;
  offset.value = 0;
  requestPage();
}

function requestPage(): void {
  if (!props.result || visibleColumns.value.length === 0) {
    return;
  }

  const payload: {
    offset: number;
    limit: number;
    sort?: { column: string; dir: 'asc' | 'desc' };
    filter?: { column: string; value: string };
  } = {
    offset: offset.value,
    limit: limit.value
  };

  if (sortColumn.value && sortDir.value) {
    payload.sort = {
      column: sortColumn.value,
      dir: sortDir.value
    };
  }

  const normalizedFilter = filterValue.value.trim();
  if (filterColumn.value && normalizedFilter) {
    payload.filter = {
      column: filterColumn.value,
      value: normalizedFilter
    };
  }

  emit('fetch-page', payload);
}

function isEditableCell(row: Record<string, unknown>, columnName: string): boolean {
  if (!editable.value) {
    return false;
  }
  if (!Object.prototype.hasOwnProperty.call(row, props.primaryKeyColumn)) {
    return false;
  }
  return columnName !== props.primaryKeyColumn;
}

function isEditingCell(rowIndex: number, columnName: string): boolean {
  return editingCell.value?.rowIndex === rowIndex && editingCell.value?.column === columnName;
}

function isSelectedCell(rowIndex: number, columnName: string): boolean {
  return selectedCell.value?.rowIndex === rowIndex && selectedCell.value?.column === columnName;
}

function onCellClick(rowIndex: number, columnName: string): void {
  if (props.loading || !editable.value) {
    return;
  }
  if (isEditingCell(rowIndex, columnName)) {
    return;
  }
  if (selectedCell.value?.rowIndex === rowIndex && selectedCell.value.column === columnName) {
    beginEdit(rowIndex, columnName);
    return;
  }
  selectedCell.value = { rowIndex, column: columnName };
}

function onCellDblClick(rowIndex: number, columnName: string): void {
  beginEdit(rowIndex, columnName);
}

function beginEdit(rowIndex: number, columnName: string): void {
  if (props.loading || !editable.value) {
    return;
  }
  const row = localRows.value[rowIndex];
  if (!row || !isEditableCell(row, columnName)) {
    return;
  }
  editingCell.value = { rowIndex, column: columnName };
  selectedCell.value = { rowIndex, column: columnName };
  editValue.value = formatCellValue(row, columnName);
}

function cancelEdit(): void {
  editingCell.value = null;
  editValue.value = '';
}

function commitEdit(): void {
  if (!editingCell.value || !editable.value) {
    return;
  }
  const { rowIndex, column } = editingCell.value;
  const row = localRows.value[rowIndex];
  if (!row) {
    cancelEdit();
    return;
  }

  const pkValue = row[props.primaryKeyColumn];
  if (pkValue === undefined || pkValue === null) {
    cancelEdit();
    return;
  }

  const requestId = crypto.randomUUID();
  emit('update-cell', {
    requestId,
    rowIndex,
    table: props.tableName,
    pk: { [props.primaryKeyColumn]: pkValue },
    column,
    value: editValue.value
  });
  cancelEdit();
}
</script>

<template>
  <section class="dbx-grid dbx-surface dbx-border">
    <div class="dbx-grid-toolbar">
      <select :value="limit" class="dbx-grid-select" :disabled="loading" @change="onLimitChange">
        <option :value="25">25 rows</option>
        <option :value="50">50 rows</option>
        <option :value="100">100 rows</option>
      </select>

      <select v-model="filterColumn" class="dbx-grid-select" :disabled="loading || visibleColumns.length === 0">
        <option value="">Filter column</option>
        <option v-for="column in visibleColumns" :key="`filter-${column.name}`" :value="column.name">
          {{ column.name }}
        </option>
      </select>
      <input
        v-model="filterValue"
        class="dbx-grid-filter"
        type="text"
        placeholder="Contains..."
        :disabled="loading || !filterColumn"
        @keyup.enter="applyFilter"
      />
      <button class="dbx-grid-btn" :disabled="loading || !filterColumn" @click="applyFilter">Apply</button>
      <button class="dbx-grid-btn" :disabled="loading || !filterValue" @click="clearFilter">Clear</button>

      <div class="dbx-grid-page-controls">
        <button class="dbx-grid-btn" :disabled="!canGoPrev" @click="goPrev">Prev</button>
        <span class="dbx-grid-page-text">Page {{ currentPage }} / {{ totalPages }}</span>
        <button class="dbx-grid-btn" :disabled="!canGoNext" @click="goNext">Next</button>
      </div>
    </div>

    <div v-if="loading" class="dbx-grid-empty">Running query...</div>
    <div v-else-if="errorMessage" class="dbx-grid-empty error">{{ errorMessage }}</div>
    <div v-else-if="!result || visibleColumns.length === 0" class="dbx-grid-empty">No result yet.</div>
    <div v-else class="dbx-grid-scroll">
      <table>
        <thead>
          <tr>
            <th v-for="column in visibleColumns" :key="column.name">
              <button class="dbx-grid-sort" :disabled="loading" @click="toggleSort(column.name)">
                {{ column.name }}{{ sortIndicator(column.name) }}
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, rowIndex) in visibleRows" :key="rowIndex">
            <td
              v-for="column in visibleColumns"
              :key="`${rowIndex}-${column.name}`"
              :class="{
                'dbx-grid-cell-editable': isEditableCell(row, column.name),
                'dbx-grid-cell-selected': isSelectedCell(rowIndex, column.name)
              }"
              @click="onCellClick(rowIndex, column.name)"
              @dblclick="onCellDblClick(rowIndex, column.name)"
            >
              <input
                v-if="isEditingCell(rowIndex, column.name)"
                v-model="editValue"
                class="dbx-grid-cell-input"
                type="text"
                @blur="commitEdit"
                @keyup.enter="commitEdit"
                @keyup.esc="cancelEdit"
              />
              <span v-else>{{ formatCellValue(row, column.name) }}</span>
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

.dbx-grid-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--atdb-border);
  padding: 8px;
}

.dbx-grid-select,
.dbx-grid-filter {
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
  font-size: 12px;
  padding: 4px 8px;
}

.dbx-grid-filter {
  min-width: 160px;
}

.dbx-grid-btn {
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
  font-size: 12px;
  padding: 4px 8px;
  cursor: pointer;
}

.dbx-grid-btn:disabled {
  opacity: 0.65;
  cursor: default;
}

.dbx-grid-page-controls {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.dbx-grid-page-text {
  font-size: 12px;
  opacity: 0.85;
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

.dbx-grid-sort {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  width: 100%;
  text-align: left;
  padding: 0;
  cursor: pointer;
}

.dbx-grid-sort:disabled {
  cursor: default;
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

.dbx-grid-cell-editable {
  cursor: text;
}

.dbx-grid-cell-selected {
  outline: 1px solid var(--vscode-focusBorder, var(--atdb-border));
  outline-offset: -1px;
}

.dbx-grid-cell-input {
  width: 100%;
  border: 1px solid var(--vscode-focusBorder, var(--atdb-border));
  border-radius: 4px;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
  padding: 2px 6px;
  font: inherit;
}
</style>
