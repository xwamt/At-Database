<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue';
import { Sparkles, Key, ArrowUp, ArrowDown, Search, X, Check } from '@lucide/vue';
import type { DbxColumn } from './DbxDataGrid.vue';
import { t } from '../../i18n';

const props = defineProps<{
  columns: DbxColumn[];
  whereText: string;
  currentOrderBy: string;
  primaryKeyColumns?: string[];
}>();

const emit = defineEmits<{
  select: [orderByClause: string];
  close: [];
}>();

const search = ref('');
const dropdownRef = ref<HTMLDivElement | null>(null);

// Extract column names that appear in the WHERE text
const whereExtractedColumns = computed(() => {
  const text = props.whereText.toLowerCase();
  if (!text) return [];
  const found: DbxColumn[] = [];
  for (const col of props.columns) {
    const colNameLower = col.name.toLowerCase();
    // Check if column name exists as a word or identifier in the WHERE clause
    const regex = new RegExp(`\\b${colNameLower}\\b`, 'i');
    if (regex.test(text)) {
      found.push(col);
    }
  }
  return found;
});

// Primary key or time-like columns for fallback recommendations
const priorityColumns = computed(() => {
  const list: DbxColumn[] = [];
  for (const col of props.columns) {
    const lower = col.name.toLowerCase();
    const isPk = props.primaryKeyColumns?.includes(col.name);
    const isTime = lower.includes('time') || lower.includes('date') || lower.includes('created') || lower.includes('updated');
    if (isPk || isTime) {
      if (!list.some((c) => c.name === col.name)) {
        list.push(col);
      }
    }
  }
  return list;
});

const filteredColumns = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return props.columns;
  return props.columns.filter((c) =>
    c.name.toLowerCase().includes(q) || c.dataType.toLowerCase().includes(q)
  );
});

function applySort(clause: string): void {
  emit('select', clause);
  emit('close');
}

let cleanupTimer: ReturnType<typeof setTimeout> | null = null;

function onOutsideClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (dropdownRef.value?.contains(target as Node) || target.closest('.dbx-order-btn')) {
    return;
  }
  emit('close');
}

onMounted(() => {
  cleanupTimer = setTimeout(() => {
    window.addEventListener('pointerdown', onOutsideClick, false);
  }, 100);
});

onUnmounted(() => {
  if (cleanupTimer) clearTimeout(cleanupTimer);
  window.removeEventListener('pointerdown', onOutsideClick, false);
});
</script>

<template>
  <div ref="dropdownRef" class="smart-sort-dropdown dbx-surface" @click.stop>
    <!-- Section 1: Where Recommendations -->
    <div v-if="whereExtractedColumns.length > 0" class="sort-section">
      <div class="section-label recommendation-label">
        <Sparkles :size="12" class="sparkle-icon" />
        <span>{{ t('smartSort.whereLabel') }}</span>
      </div>
      <div class="smart-items">
        <template v-for="col in whereExtractedColumns" :key="col.name">
          <button
            type="button"
            class="smart-item-btn"
            :class="{ active: currentOrderBy.toLowerCase() === `${col.name.toLowerCase()} desc` }"
            @click="applySort(`${col.name} DESC`)"
          >
            <span>{{ col.name }}</span>
            <span class="dir-badge desc">{{ t('smartSort.desc') }}</span>
          </button>
          <button
            type="button"
            class="smart-item-btn"
            :class="{ active: currentOrderBy.toLowerCase() === `${col.name.toLowerCase()} asc` }"
            @click="applySort(`${col.name} ASC`)"
          >
            <span>{{ col.name }}</span>
            <span class="dir-badge asc">{{ t('smartSort.asc') }}</span>
          </button>
        </template>
        <!-- Multi-column combo if multiple columns found in where -->
        <button
          v-if="whereExtractedColumns.length >= 2"
          type="button"
          class="smart-item-btn combo-btn"
          @click="applySort(whereExtractedColumns.map((c) => `${c.name} DESC`).join(', '))"
        >
          <span>{{ t('smartSort.combo', { cols: whereExtractedColumns.map((c) => c.name).join(' + ') }) }}</span>
          <span class="dir-badge desc">DESC</span>
        </button>
      </div>
    </div>

    <!-- Section 2: PK & Common Sorts -->
    <div v-if="priorityColumns.length > 0" class="sort-section">
      <div class="section-label">
        <Key :size="12" />
        <span>{{ t('smartSort.priorityLabel') }}</span>
      </div>
      <div class="smart-items">
        <template v-for="col in priorityColumns" :key="col.name">
          <button
            type="button"
            class="smart-item-btn"
            :class="{ active: currentOrderBy.toLowerCase() === `${col.name.toLowerCase()} desc` }"
            @click="applySort(`${col.name} DESC`)"
          >
            <Key v-if="primaryKeyColumns?.includes(col.name)" :size="11" class="pk-icon" />
            <span>{{ col.name }}</span>
            <span class="dir-badge desc">{{ t('smartSort.desc') }}</span>
          </button>
          <button
            type="button"
            class="smart-item-btn"
            :class="{ active: currentOrderBy.toLowerCase() === `${col.name.toLowerCase()} asc` }"
            @click="applySort(`${col.name} ASC`)"
          >
            <Key v-if="primaryKeyColumns?.includes(col.name)" :size="11" class="pk-icon" />
            <span>{{ col.name }}</span>
            <span class="dir-badge asc">{{ t('smartSort.asc') }}</span>
          </button>
        </template>
      </div>
    </div>

    <!-- Section 3: All Columns -->
    <div class="sort-section all-cols-section">
      <div class="search-wrap">
        <Search :size="12" class="search-icon" />
        <input
          v-model="search"
          type="text"
          class="search-input"
          :placeholder="t('smartSort.searchPlaceholder')"
        />
        <button v-if="search" type="button" class="dbx-icon-btn" @click="search = ''">
          <X :size="12" />
        </button>
      </div>

      <div class="cols-scroll-list">
        <div
          v-for="col in filteredColumns"
          :key="col.name"
          class="col-sort-row"
        >
          <span class="col-name" :title="col.name">{{ col.name }}</span>
          <div class="sort-dir-actions">
            <button
              type="button"
              class="dir-toggle-btn"
              :class="{ active: currentOrderBy.toLowerCase() === `${col.name.toLowerCase()} asc` }"
              :title="t('smartSort.asc')"
              @click="applySort(`${col.name} ASC`)"
            >
              <ArrowUp :size="11" />
              ASC
            </button>
            <button
              type="button"
              class="dir-toggle-btn"
              :class="{ active: currentOrderBy.toLowerCase() === `${col.name.toLowerCase()} desc` }"
              :title="t('smartSort.desc')"
              @click="applySort(`${col.name} DESC`)"
            >
              <ArrowDown :size="11" />
              DESC
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="dropdown-footer">
      <button
        type="button"
        class="dbx-btn dbx-btn-compact"
        :disabled="!currentOrderBy"
        @click="applySort('')"
      >
        {{ t('smartSort.clear') }}
      </button>
      <button
        type="button"
        class="dbx-btn dbx-btn-compact"
        @click="emit('close')"
      >
        {{ t('smartSort.close') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.smart-sort-dropdown {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  width: 320px;
  background: var(--vscode-editor-background, var(--background));
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  z-index: 120;
  display: flex;
  flex-direction: column;
  font-size: 12px;
  overflow: hidden;
}

.sort-section {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}

.section-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  opacity: 0.75;
  margin-bottom: 6px;
}

.recommendation-label {
  color: #3b82f6;
  opacity: 1;
}

.sparkle-icon {
  color: #f59e0b;
}

.smart-items {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.smart-item-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: color-mix(in srgb, var(--muted) 40%, transparent);
  color: inherit;
  font-size: 11px;
  cursor: pointer;
  text-align: left;
}

.smart-item-btn:hover {
  background: var(--muted);
  border-color: var(--primary, #3b82f6);
}

.smart-item-btn.active {
  background: color-mix(in srgb, var(--primary, #3b82f6) 15%, transparent);
  border-color: var(--primary, #3b82f6);
}

.dir-badge {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  font-weight: 500;
}

.dir-badge.desc {
  background: color-mix(in srgb, #ef4444 20%, transparent);
  color: #ef4444;
}

.dir-badge.asc {
  background: color-mix(in srgb, #10b981 20%, transparent);
  color: #10b981;
}

.combo-btn {
  font-weight: 500;
}

.pk-icon {
  color: #e5a00d;
}

.search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--muted);
  border-radius: 4px;
  padding: 2px 6px;
  border: 1px solid var(--border);
  margin-bottom: 6px;
}

.search-icon {
  opacity: 0.6;
}

.search-input {
  flex: 1;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 11px;
  outline: none;
}

.cols-scroll-list {
  max-height: 140px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.col-sort-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 6px;
  border-radius: 4px;
}

.col-sort-row:hover {
  background: var(--muted);
}

.col-name {
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sort-dir-actions {
  display: flex;
  gap: 4px;
}

.dir-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  padding: 1px 4px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.dir-toggle-btn:hover {
  background: var(--muted);
}

.dir-toggle-btn.active {
  background: var(--primary, #3b82f6);
  color: #fff;
  border-color: var(--primary, #3b82f6);
}

.dropdown-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  background: color-mix(in srgb, var(--muted) 20%, transparent);
}
</style>
