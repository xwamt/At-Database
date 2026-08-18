<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue';
import { Search, Key, X, CheckSquare, Square, RotateCcw } from '@lucide/vue';
import type { DbxColumn } from './DbxDataGrid.vue';
import { t } from '../../i18n';

const props = defineProps<{
  columns: DbxColumn[];
  visibleColumns: string[];
  primaryKeyColumns?: string[];
}>();

const emit = defineEmits<{
  'update:visibleColumns': [columns: string[]];
  close: [];
}>();

const search = ref('');
const popoverRef = ref<HTMLDivElement | null>(null);

const filteredColumns = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return props.columns;
  return props.columns.filter((c) =>
    c.name.toLowerCase().includes(q) || c.dataType.toLowerCase().includes(q)
  );
});

function isSelected(name: string): boolean {
  return props.visibleColumns.includes(name);
}

function toggleColumn(name: string): void {
  const current = new Set(props.visibleColumns);
  if (current.has(name)) {
    if (current.size <= 1) {
      return; // Keep at least one column visible
    }
    current.delete(name);
  } else {
    current.add(name);
  }
  emit('update:visibleColumns', Array.from(current));
}

function selectAll(): void {
  emit('update:visibleColumns', props.columns.map((c) => c.name));
}

function invertSelection(): void {
  const current = new Set(props.visibleColumns);
  const inverted = props.columns
    .map((c) => c.name)
    .filter((name) => !current.has(name));
  if (inverted.length === 0) {
    emit('update:visibleColumns', props.columns.map((c) => c.name));
  } else {
    emit('update:visibleColumns', inverted);
  }
}

function resetSelection(): void {
  emit('update:visibleColumns', props.columns.map((c) => c.name));
  search.value = '';
}

function onOutsideClick(event: MouseEvent): void {
  if (popoverRef.value && !popoverRef.value.contains(event.target as Node)) {
    emit('close');
  }
}

onMounted(() => {
  setTimeout(() => {
    window.addEventListener('pointerdown', onOutsideClick, true);
  }, 50);
});

onUnmounted(() => {
  window.removeEventListener('pointerdown', onOutsideClick, true);
});
</script>

<template>
  <div ref="popoverRef" class="column-filter-popover dbx-surface" @click.stop>
    <div class="popover-header">
      <div class="search-input-wrap">
        <Search :size="12" class="search-icon" />
        <input
          v-model="search"
          type="text"
          :placeholder="t('colFilter.searchPlaceholder')"
          class="search-input"
          autofocus
        />
        <button v-if="search" type="button" class="dbx-icon-btn" @click="search = ''">
          <X :size="12" />
        </button>
      </div>
      <button type="button" class="dbx-icon-btn close-btn" :title="t('colFilter.close')" @click="emit('close')">
        <X :size="14" />
      </button>
    </div>

    <div class="popover-toolbar">
      <button type="button" class="tool-btn" @click="selectAll">
        <CheckSquare :size="12" />
        {{ t('colFilter.selectAll') }}
      </button>
      <button type="button" class="tool-btn" @click="invertSelection">
        <Square :size="12" />
        {{ t('colFilter.invert') }}
      </button>
      <button type="button" class="tool-btn" @click="resetSelection">
        <RotateCcw :size="12" />
        {{ t('colFilter.reset') }}
      </button>
      <span class="selected-count">
        {{ t('colFilter.selectedCount', { count: visibleColumns.length, total: columns.length }) }}
      </span>
    </div>

    <div class="column-list">
      <div
        v-for="col in filteredColumns"
        :key="col.name"
        class="column-item"
        :class="{ checked: isSelected(col.name) }"
        @click="toggleColumn(col.name)"
      >
        <input
          type="checkbox"
          :checked="isSelected(col.name)"
          class="column-checkbox"
          @click.stop="toggleColumn(col.name)"
        />
        <Key
          v-if="primaryKeyColumns?.includes(col.name)"
          :size="12"
          class="pk-icon"
          :title="t('colFilter.primaryKey')"
        />
        <span class="col-name" :title="col.name">{{ col.name }}</span>
        <span class="col-type">{{ col.dataType }}</span>
      </div>
      <div v-if="filteredColumns.length === 0" class="empty-state">
        {{ t('colFilter.noColumns') }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.column-filter-popover {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  width: 280px;
  max-height: 380px;
  background: var(--vscode-editor-background, var(--background));
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  z-index: 120;
  display: flex;
  flex-direction: column;
  font-size: 12px;
  overflow: hidden;
}

.popover-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}

.search-input-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--muted);
  border-radius: 4px;
  padding: 2px 6px;
  border: 1px solid var(--border);
}

.search-icon {
  opacity: 0.6;
}

.search-input {
  flex: 1;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 12px;
  outline: none;
  width: 100%;
}

.popover-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--muted) 40%, transparent);
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: none;
  color: var(--foreground);
  font-size: 11px;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 4px;
  opacity: 0.85;
}

.tool-btn:hover {
  background: var(--muted);
  opacity: 1;
}

.selected-count {
  margin-left: auto;
  font-size: 11px;
  opacity: 0.65;
}

.column-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
  max-height: 250px;
}

.column-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  cursor: pointer;
  user-select: none;
  transition: background 0.1s;
}

.column-item:hover {
  background: var(--muted);
}

.column-item.checked {
  color: var(--foreground);
}

.column-checkbox {
  cursor: pointer;
}

.pk-icon {
  color: #e5a00d;
  flex-shrink: 0;
}

.col-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--vscode-editor-font-family, monospace);
}

.col-type {
  font-size: 10px;
  opacity: 0.6;
  font-family: var(--vscode-editor-font-family, monospace);
}

.empty-state {
  padding: 16px;
  text-align: center;
  opacity: 0.6;
}
</style>
