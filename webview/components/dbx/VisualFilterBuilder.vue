<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { Plus, Trash2, X, Eye, EyeOff, ChevronDown, Check, Search, GripVertical } from '@lucide/vue';
import type { DbxColumn } from './DbxDataGrid.vue';
import { t } from '../../i18n';

export interface ConditionRow {
  id: string;
  logic: 'AND' | 'OR';
  column: string;
  op: string;
  value: string;
  enabled: boolean;
}

const props = defineProps<{
  columns: DbxColumn[];
  currentWhere?: string;
}>();

const emit = defineEmits<{
  apply: [whereClause: string];
  close: [];
}>();

const popoverRef = ref<HTMLDivElement | null>(null);
const activeDropdown = ref<{ rowIndex: number; type: 'column' | 'op' } | null>(null);
const columnSearchText = ref('');

const OPERATORS = [
  { get label() { return t('filterBuilder.opEquals'); }, value: '=', get tip() { return t('filterBuilder.tipEquals'); } },
  { get label() { return t('filterBuilder.opNotEquals'); }, value: '!=', get tip() { return t('filterBuilder.tipNotEquals'); } },
  { get label() { return t('filterBuilder.opContains'); }, value: 'LIKE', get tip() { return t('filterBuilder.tipContains'); } },
  { get label() { return t('filterBuilder.opNotContains'); }, value: 'NOT LIKE', get tip() { return t('filterBuilder.tipNotContains'); } },
  { get label() { return t('filterBuilder.opStartsWith'); }, value: 'STARTS_WITH', get tip() { return t('filterBuilder.tipStartsWith'); } },
  { get label() { return t('filterBuilder.opEndsWith'); }, value: 'ENDS_WITH', get tip() { return t('filterBuilder.tipEndsWith'); } },
  { get label() { return t('filterBuilder.opGreaterThan'); }, value: '>', get tip() { return t('filterBuilder.tipGreaterThan'); } },
  { get label() { return t('filterBuilder.opGreaterThanOrEqual'); }, value: '>=', get tip() { return t('filterBuilder.tipGreaterThanOrEqual'); } },
  { get label() { return t('filterBuilder.opLessThan'); }, value: '<', get tip() { return t('filterBuilder.tipLessThan'); } },
  { get label() { return t('filterBuilder.opLessThanOrEqual'); }, value: '<=', get tip() { return t('filterBuilder.tipLessThanOrEqual'); } },
  { get label() { return t('filterBuilder.opIsNull'); }, value: 'IS NULL', tip: 'IS NULL' },
  { get label() { return t('filterBuilder.opIsNotNull'); }, value: 'IS NOT NULL', tip: 'IS NOT NULL' },
  { get label() { return t('filterBuilder.opIn'); }, value: 'IN', tip: 'IN (1, 2, 3)' },
  { get label() { return t('filterBuilder.opNotIn'); }, value: 'NOT IN', tip: 'NOT IN (1, 2, 3)' }
];

let nextId = 1;
function genId(): string {
  return `cond_${Date.now()}_${nextId++}`;
}

function splitLogicalClauses(sql: string): Array<{ logic: 'AND' | 'OR'; expr: string }> {
  const result: Array<{ logic: 'AND' | 'OR'; expr: string }> = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let parenDepth = 0;
  let currentLogic: 'AND' | 'OR' = 'AND';

  const tokens = sql.split(/(\s+)/);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    const trimmedUpper = token.trim().toUpperCase();

    for (const char of token) {
      if (char === "'" && !inDoubleQuote) inSingleQuote = !inSingleQuote;
      else if (char === '"' && !inSingleQuote) inDoubleQuote = !inDoubleQuote;
      else if (char === '(' && !inSingleQuote && !inDoubleQuote) parenDepth++;
      else if (char === ')' && !inSingleQuote && !inDoubleQuote) parenDepth--;
    }

    if (!inSingleQuote && !inDoubleQuote && parenDepth === 0 && (trimmedUpper === 'AND' || trimmedUpper === 'OR')) {
      if (current.trim()) {
        result.push({ logic: currentLogic, expr: current.trim() });
      }
      currentLogic = trimmedUpper as 'AND' | 'OR';
      current = '';
    } else {
      current += token;
    }
    i++;
  }

  if (current.trim()) {
    result.push({ logic: currentLogic, expr: current.trim() });
  }

  return result;
}

function parseSingleExpression(expr: string, logic: 'AND' | 'OR', columns: DbxColumn[]): ConditionRow {
  const defaultCol = columns[0]?.name ?? '';

  // 1. IS NOT NULL / IS NULL
  const nullMatch = expr.match(/^[`"]?([\w]+)[`"]?\s+(IS\s+NOT\s+NULL|IS\s+NULL)$/i);
  if (nullMatch) {
    return {
      id: genId(),
      logic,
      column: nullMatch[1],
      op: nullMatch[2].toUpperCase().replace(/\s+/g, ' '),
      value: '',
      enabled: true
    };
  }

  // 2. NOT IN / IN
  const inMatch = expr.match(/^[`"]?([\w]+)[`"]?\s+(NOT\s+IN|IN)\s*\(([\s\S]*)\)$/i);
  if (inMatch) {
    return {
      id: genId(),
      logic,
      column: inMatch[1],
      op: inMatch[2].toUpperCase().replace(/\s+/g, ' '),
      value: inMatch[3].trim(),
      enabled: true
    };
  }

  // 3. NOT LIKE / LIKE
  const likeMatch = expr.match(/^[`"]?([\w]+)[`"]?\s+(NOT\s+LIKE|LIKE)\s+['"]?([\s\S]*?)['"]?$/i);
  if (likeMatch) {
    const col = likeMatch[1];
    const opRaw = likeMatch[2].toUpperCase().replace(/\s+/g, ' ');
    let val = likeMatch[3].replace(/^['"]|['"]$/g, '');
    let op = opRaw;
    if (opRaw === 'LIKE') {
      if (val.startsWith('%') && val.endsWith('%') && val.length >= 2) {
        op = 'LIKE';
        val = val.slice(1, -1);
      } else if (val.endsWith('%') && !val.startsWith('%')) {
        op = 'STARTS_WITH';
        val = val.slice(0, -1);
      } else if (val.startsWith('%') && !val.endsWith('%')) {
        op = 'ENDS_WITH';
        val = val.slice(1);
      }
    } else if (opRaw === 'NOT LIKE') {
      if (val.startsWith('%') && val.endsWith('%') && val.length >= 2) {
        val = val.slice(1, -1);
      }
    }
    return {
      id: genId(),
      logic,
      column: col,
      op,
      value: val,
      enabled: true
    };
  }

  // 4. Comparison operators (=, !=, <>, >=, <=, >, <)
  const compMatch = expr.match(/^[`"]?([\w]+)[`"]?\s*(=|!=|<>|>=|<=|>|<)\s*([\s\S]*)$/);
  if (compMatch) {
    const col = compMatch[1];
    let op = compMatch[2];
    if (op === '<>') op = '!=';
    let val = compMatch[3].trim();
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      val = val.slice(1, -1).replace(/''/g, "'");
    }
    return {
      id: genId(),
      logic,
      column: col,
      op,
      value: val,
      enabled: true
    };
  }

  return {
    id: genId(),
    logic,
    column: defaultCol,
    op: '=',
    value: expr,
    enabled: true
  };
}

function parseWhereClause(rawText: string, columns: DbxColumn[]): ConditionRow[] {
  const text = rawText.trim().replace(/^WHERE\s+/i, '').trim();
  const defaultCol = columns[0]?.name ?? '';
  if (!text) {
    return [
      {
        id: genId(),
        logic: 'AND',
        column: defaultCol,
        op: '=',
        value: '',
        enabled: true
      }
    ];
  }

  const clauses = splitLogicalClauses(text);
  if (clauses.length === 0) {
    return [
      {
        id: genId(),
        logic: 'AND',
        column: defaultCol,
        op: '=',
        value: '',
        enabled: true
      }
    ];
  }

  return clauses.map((c) => parseSingleExpression(c.expr, c.logic, columns));
}

const conditions = ref<ConditionRow[]>([]);

function initConditions(): void {
  conditions.value = parseWhereClause(props.currentWhere ?? '', props.columns);
}

initConditions();

watch(
  () => props.currentWhere,
  (newWhere) => {
    conditions.value = parseWhereClause(newWhere ?? '', props.columns);
  }
);

const filteredColumns = computed(() => {
  const q = columnSearchText.value.trim().toLowerCase();
  if (!q) return props.columns;
  return props.columns.filter((c) =>
    c.name.toLowerCase().includes(q) || (c.dataType && c.dataType.toLowerCase().includes(q))
  );
});

function toggleDropdown(rowIndex: number, type: 'column' | 'op', event: MouseEvent): void {
  event.stopPropagation();
  if (activeDropdown.value?.rowIndex === rowIndex && activeDropdown.value?.type === type) {
    activeDropdown.value = null;
  } else {
    activeDropdown.value = { rowIndex, type };
    columnSearchText.value = '';
  }
}

function selectColumn(rowIndex: number, colName: string): void {
  if (conditions.value[rowIndex]) {
    conditions.value[rowIndex].column = colName;
  }
  activeDropdown.value = null;
}

function selectOperator(rowIndex: number, opValue: string): void {
  if (conditions.value[rowIndex]) {
    conditions.value[rowIndex].op = opValue;
  }
  activeDropdown.value = null;
}

function getOpLabel(opValue: string): string {
  const found = OPERATORS.find((o) => o.value === opValue);
  return found ? found.label : opValue;
}

function addCondition(): void {
  const firstCol = props.columns[0]?.name ?? '';
  conditions.value.push({
    id: genId(),
    logic: 'AND',
    column: firstCol,
    op: '=',
    value: '',
    enabled: true
  });
  activeDropdown.value = null;
}

function removeCondition(index: number): void {
  conditions.value.splice(index, 1);
  if (conditions.value.length === 0) {
    addCondition();
  }
  activeDropdown.value = null;
}

function toggleRowEnabled(index: number): void {
  if (conditions.value[index]) {
    conditions.value[index].enabled = !conditions.value[index].enabled;
  }
}

function buildWhereClause(): string {
  const parts: string[] = [];
  for (let i = 0; i < conditions.value.length; i++) {
    const c = conditions.value[i];
    if (!c.enabled || !c.column) continue;
    const isNullOp = c.op === 'IS NULL' || c.op === 'IS NOT NULL';
    const val = c.value.trim();
    if (!isNullOp && !val) continue;

    let expr = '';
    if (isNullOp) {
      expr = `${c.column} ${c.op}`;
    } else if (c.op === 'LIKE' || c.op === 'NOT LIKE') {
      const formattedVal = val.includes('%') ? val : `%${val}%`;
      expr = `${c.column} ${c.op} '${formattedVal.replace(/'/g, "''")}'`;
    } else if (c.op === 'STARTS_WITH') {
      const formattedVal = val.endsWith('%') ? val : `${val}%`;
      expr = `${c.column} LIKE '${formattedVal.replace(/'/g, "''")}'`;
    } else if (c.op === 'ENDS_WITH') {
      const formattedVal = val.startsWith('%') ? val : `%${val}`;
      expr = `${c.column} LIKE '${formattedVal.replace(/'/g, "''")}'`;
    } else if (c.op === 'IN' || c.op === 'NOT IN') {
      const inVal = val.startsWith('(') && val.endsWith(')') ? val : `(${val})`;
      expr = `${c.column} ${c.op} ${inVal}`;
    } else {
      const isNum = /^-?\d+(\.\d+)?$/.test(val);
      const formattedVal = isNum ? val : `'${val.replace(/'/g, "''")}'`;
      expr = `${c.column} ${c.op} ${formattedVal}`;
    }

    if (parts.length === 0) {
      parts.push(expr);
    } else {
      parts.push(`${c.logic} ${expr}`);
    }
  }
  return parts.join(' ');
}

function onApply(): void {
  const clause = buildWhereClause();
  emit('apply', clause);
  emit('close');
}

function onClear(): void {
  const defaultCol = props.columns[0]?.name ?? '';
  conditions.value = [
    {
      id: genId(),
      logic: 'AND',
      column: defaultCol,
      op: '=',
      value: '',
      enabled: true
    }
  ];
  emit('apply', '');
  emit('close');
}

function onReset(): void {
  initConditions();
}

let cleanupTimer: ReturnType<typeof setTimeout> | null = null;

function onOutsideClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (popoverRef.value?.contains(target as Node) || target.closest('.dbx-filter-btn')) {
    if (!target.closest('.dropdown-trigger') && !target.closest('.dropdown-menu')) {
      activeDropdown.value = null;
    }
    return;
  }
  activeDropdown.value = null;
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
  <div ref="popoverRef" class="filter-builder-popover dbx-surface" @click.stop>
    <!-- Header -->
    <div class="popover-header">
      <div class="header-title">
        <span>{{ t('filterBuilder.title') }}</span>
      </div>
      <button type="button" class="clear-all-btn" :title="t('filterBuilder.clearAllTitle')" @click="onClear">
        <Trash2 :size="13" />
        <span>{{ t('filterBuilder.clearAll') }}</span>
      </button>
    </div>

    <!-- Conditions List -->
    <div class="conditions-container">
      <div
        v-for="(cond, idx) in conditions"
        :key="cond.id"
        class="condition-row"
        :class="{ 'row-disabled': !cond.enabled }"
        :style="{ zIndex: activeDropdown?.rowIndex === idx ? 200 : (conditions.length - idx) }"
      >
        <!-- Row Drag / Handle -->
        <span class="row-drag-handle" :title="t('filterBuilder.conditionTip')">
          <GripVertical :size="14" />
        </span>

        <!-- Logic Connector (for index > 0) -->
        <div v-if="idx > 0" class="logic-toggle">
          <button
            type="button"
            class="logic-btn"
            :class="{ active: cond.logic === 'AND' }"
            @click="cond.logic = cond.logic === 'AND' ? 'OR' : 'AND'"
          >
            {{ cond.logic }}
          </button>
        </div>

        <!-- Field Selector Dropdown Button -->
        <div
          class="dropdown-wrapper"
          :class="{ 'has-active-dropdown': activeDropdown?.rowIndex === idx && activeDropdown?.type === 'column' }"
        >
          <button
            type="button"
            class="dropdown-trigger field-btn"
            :class="{ active: activeDropdown?.rowIndex === idx && activeDropdown?.type === 'column' }"
            @click="toggleDropdown(idx, 'column', $event)"
          >
            <span class="btn-text" :title="cond.column || t('filterBuilder.selectColumn')">
              {{ cond.column || t('filterBuilder.column') }}
            </span>
            <ChevronDown :size="12" class="arrow-icon" />
          </button>

          <!-- Field Dropdown Menu -->
          <div
            v-if="activeDropdown?.rowIndex === idx && activeDropdown?.type === 'column'"
            class="dropdown-menu field-menu dbx-surface"
            @click.stop
          >
            <div v-if="columns.length > 5" class="menu-search-box">
              <Search :size="12" class="search-icon" />
              <input
                v-model="columnSearchText"
                type="text"
                :placeholder="t('filterBuilder.searchColumn')"
                class="search-input"
                autoFocus
              />
            </div>
            <div class="menu-items-scroll">
              <button
                v-for="col in filteredColumns"
                :key="col.name"
                type="button"
                class="menu-item field-item"
                :class="{ selected: cond.column === col.name }"
                @click="selectColumn(idx, col.name)"
              >
                <span class="col-name">{{ col.name }}</span>
                <span v-if="col.dataType" class="col-type">{{ col.dataType }}</span>
                <Check v-if="cond.column === col.name" :size="12" class="check-icon" />
              </button>
              <div v-if="filteredColumns.length === 0" class="menu-empty">
                {{ t('filterBuilder.noMatchingColumn') }}
              </div>
            </div>
          </div>
        </div>

        <!-- Operator Selector Dropdown Button -->
        <div
          class="dropdown-wrapper"
          :class="{ 'has-active-dropdown': activeDropdown?.rowIndex === idx && activeDropdown?.type === 'op' }"
        >
          <button
            type="button"
            class="dropdown-trigger op-btn"
            :class="{ active: activeDropdown?.rowIndex === idx && activeDropdown?.type === 'op' }"
            @click="toggleDropdown(idx, 'op', $event)"
          >
            <span class="btn-text">{{ getOpLabel(cond.op) }}</span>
            <ChevronDown :size="12" class="arrow-icon" />
          </button>

          <!-- Operator Dropdown Menu -->
          <div
            v-if="activeDropdown?.rowIndex === idx && activeDropdown?.type === 'op'"
            class="dropdown-menu op-menu dbx-surface"
            @click.stop
          >
            <div class="menu-items-scroll">
              <button
                v-for="op in OPERATORS"
                :key="op.value"
                type="button"
                class="menu-item op-item"
                :class="{ selected: cond.op === op.value }"
                @click="selectOperator(idx, op.value)"
              >
                <span class="op-name">{{ op.label }}</span>
                <span class="op-tip">{{ op.tip }}</span>
                <Check v-if="cond.op === op.value" :size="12" class="check-icon" />
              </button>
            </div>
          </div>
        </div>

        <!-- Value Input -->
        <div class="val-input-wrapper">
          <input
            v-if="cond.op !== 'IS NULL' && cond.op !== 'IS NOT NULL'"
            v-model="cond.value"
            type="text"
            class="val-input"
            :placeholder="t('filterBuilder.valuePlaceholder')"
            :disabled="!cond.enabled"
            @keydown.enter.prevent="onApply"
          />
          <div v-else class="null-val-placeholder">
            {{ t('filterBuilder.noValueNeeded') }}
          </div>
        </div>

        <!-- Enable/Disable Eye Toggle -->
        <button
          type="button"
          class="action-icon-btn eye-btn"
          :class="{ disabled: !cond.enabled }"
          :title="cond.enabled ? t('filterBuilder.disableCondition') : t('filterBuilder.enableCondition')"
          @click="toggleRowEnabled(idx)"
        >
          <Eye v-if="cond.enabled" :size="14" />
          <EyeOff v-else :size="14" />
        </button>

        <!-- Remove Row Button -->
        <button
          type="button"
          class="action-icon-btn remove-btn"
          :title="t('filterBuilder.deleteCondition')"
          :disabled="conditions.length <= 1"
          @click="removeCondition(idx)"
        >
          <X :size="14" />
        </button>
      </div>
    </div>

    <!-- Footer -->
    <div class="popover-footer">
      <button type="button" class="add-btn" @click="addCondition">
        <Plus :size="14" />
        <span>{{ t('filterBuilder.addCondition') }}</span>
      </button>

      <div class="footer-spacer" />

      <button type="button" class="reset-btn" @click="onReset">
        {{ t('filterBuilder.reset') }}
      </button>
      <button type="button" class="apply-btn" @click="onApply">
        {{ t('filterBuilder.apply') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.filter-builder-popover {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 6px;
  width: 560px;
  max-width: calc(100vw - 32px);
  background: var(--vscode-editor-background, #ffffff);
  color: var(--vscode-editor-foreground, #1e293b);
  border: 1px solid var(--vscode-widget-border, #e2e8f0);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08);
  z-index: 200;
  display: flex;
  flex-direction: column;
  font-size: 13px;
  user-select: none;
}

.popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px 6px 16px;
}

.header-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--vscode-foreground, inherit);
}

.clear-all-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: transparent;
  border: none;
  color: var(--vscode-descriptionForeground, #64748b);
  font-size: 12px;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 4px;
  transition: all 0.15s ease;
}

.clear-all-btn:hover {
  color: var(--vscode-errorForeground, #ef4444);
  background: color-mix(in srgb, var(--vscode-errorForeground, #ef4444) 10%, transparent);
}

.conditions-container {
  padding: 6px 16px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: visible;
  position: relative;
}

.condition-row {
  display: flex;
  align-items: center;
  gap: 8px;
  position: relative;
  transition: opacity 0.15s ease;
}

.row-disabled {
  opacity: 0.45;
}

.row-drag-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--vscode-descriptionForeground, #94a3b8);
  cursor: grab;
  padding: 2px;
}

.logic-toggle {
  display: inline-flex;
}

.logic-btn {
  background: color-mix(in srgb, var(--vscode-button-background, #3b82f6) 12%, transparent);
  color: var(--vscode-button-background, #2563eb);
  border: 1px solid color-mix(in srgb, var(--vscode-button-background, #3b82f6) 30%, transparent);
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  padding: 4px 6px;
  cursor: pointer;
}

.dropdown-wrapper {
  position: relative;
}

.dropdown-wrapper.has-active-dropdown {
  z-index: 500;
}

.dropdown-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  background: var(--vscode-input-background, #ffffff);
  color: var(--vscode-input-foreground, inherit);
  border: 1px solid var(--vscode-input-border, #cbd5e1);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
}

.dropdown-trigger:hover,
.dropdown-trigger.active {
  border-color: var(--vscode-focusBorder, #3b82f6);
  box-shadow: 0 0 0 1px var(--vscode-focusBorder, #3b82f6);
}

.field-btn {
  min-width: 130px;
  max-width: 170px;
}

.op-btn {
  min-width: 90px;
}

.btn-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.arrow-icon {
  opacity: 0.6;
  flex-shrink: 0;
}

.dropdown-menu {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 4px;
  background: var(--vscode-dropdown-background, var(--vscode-editor-background, #ffffff));
  color: var(--vscode-dropdown-foreground, inherit);
  border: 1px solid var(--vscode-dropdown-border, var(--vscode-widget-border, #cbd5e1));
  border-radius: 8px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.28);
  z-index: 999;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.field-menu {
  width: 220px;
}

.op-menu {
  width: 190px;
}

.menu-search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--vscode-widget-border, #e2e8f0);
  background: color-mix(in srgb, var(--vscode-input-background, #000) 4%, transparent);
}

.search-icon {
  color: var(--vscode-descriptionForeground, #94a3b8);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  font-size: 12px;
  color: inherit;
}

.menu-items-scroll {
  max-height: 220px;
  overflow-y: auto;
  padding: 4px;
}

.menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
  transition: background 0.1s ease;
}

.menu-item:hover {
  background: var(--vscode-list-hoverBackground, #f1f5f9);
}

.menu-item.selected {
  background: var(--vscode-list-activeSelectionBackground, #e0f2fe);
  color: var(--vscode-list-activeSelectionForeground, #0369a1);
  font-weight: 600;
}

.col-name {
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.col-type {
  font-size: 11px;
  color: var(--vscode-descriptionForeground, #64748b);
  opacity: 0.8;
}

.op-name {
  font-weight: 500;
}

.op-tip {
  font-size: 10px;
  color: var(--vscode-descriptionForeground, #64748b);
  opacity: 0.7;
  font-family: monospace;
}

.check-icon {
  color: var(--vscode-focusBorder, #3b82f6);
  flex-shrink: 0;
}

.menu-empty {
  padding: 12px;
  text-align: center;
  color: var(--vscode-descriptionForeground, #94a3b8);
  font-size: 12px;
}

.val-input-wrapper {
  flex: 1;
  min-width: 100px;
}

.val-input {
  width: 100%;
  background: var(--vscode-input-background, #ffffff);
  color: var(--vscode-input-foreground, inherit);
  border: 1px solid var(--vscode-input-border, #cbd5e1);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.15s ease;
}

.val-input:focus {
  border-color: var(--vscode-focusBorder, #3b82f6);
  box-shadow: 0 0 0 1px var(--vscode-focusBorder, #3b82f6);
}

.null-val-placeholder {
  font-size: 11px;
  color: var(--vscode-descriptionForeground, #94a3b8);
  font-style: italic;
  padding: 6px 8px;
}

.action-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  background: transparent;
  border: none;
  border-radius: 6px;
  color: var(--vscode-descriptionForeground, #64748b);
  cursor: pointer;
  transition: all 0.15s ease;
}

.action-icon-btn:hover:not(:disabled) {
  background: var(--vscode-toolbar-hoverBackground, #f1f5f9);
  color: var(--vscode-foreground, #0f172a);
}

.remove-btn:hover:not(:disabled) {
  color: var(--vscode-errorForeground, #ef4444);
}

.eye-btn.disabled {
  opacity: 0.4;
}

.action-icon-btn:disabled {
  opacity: 0.25;
  cursor: not-allowed;
}

.popover-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px 12px 16px;
  border-top: 1px solid var(--vscode-widget-border, #e2e8f0);
}

.add-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: transparent;
  border: 1px dashed var(--vscode-input-border, #cbd5e1);
  color: var(--vscode-foreground, inherit);
  border-radius: 6px;
  padding: 5px 12px;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.add-btn:hover {
  border-color: var(--vscode-focusBorder, #3b82f6);
  color: var(--vscode-focusBorder, #3b82f6);
  background: color-mix(in srgb, var(--vscode-focusBorder, #3b82f6) 5%, transparent);
}

.footer-spacer {
  flex: 1;
}

.reset-btn {
  background: transparent;
  border: none;
  color: var(--vscode-descriptionForeground, #64748b);
  font-size: 12px;
  padding: 6px 10px;
  cursor: pointer;
  border-radius: 6px;
  transition: all 0.15s ease;
}

.reset-btn:hover {
  color: var(--vscode-foreground, inherit);
  background: var(--vscode-toolbar-hoverBackground, #f1f5f9);
}

.apply-btn {
  background: var(--vscode-button-background, #0f172a);
  color: var(--vscode-button-foreground, #ffffff);
  border: none;
  border-radius: 6px;
  padding: 6px 16px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease;
}

.apply-btn:hover {
  opacity: 0.9;
}
</style>
