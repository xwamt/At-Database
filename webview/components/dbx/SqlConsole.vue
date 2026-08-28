<script setup lang="ts">
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  snippet
} from '@codemirror/autocomplete';
import { defaultKeymap } from '@codemirror/commands';
import { sql as sqlLanguage } from '@codemirror/lang-sql';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { Play, Wand2, X, Terminal, Sparkles } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { formatSqlText } from '../../utils/sqlFormat';
import type { DbxColumn } from './DbxDataGrid.vue';
import { t } from '../../i18n';

const props = defineProps<{
  modelValue: string;
  loading?: boolean;
  tableName?: string;
  columns?: DbxColumn[];
}>();

const emit = defineEmits<{
  'update:modelValue': [sql: string];
  execute: [sql: string];
  close: [];
}>();

const editorHost = ref<HTMLElement | null>(null);
const consoleHeight = ref(150);
let editorView: EditorView | null = null;
const completionCompartment = new Compartment();

const SQL_KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'ORDER BY', 'GROUP BY', 'HAVING', 'LIMIT', 'OFFSET',
  'JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'FULL JOIN', 'CROSS JOIN', 'ON',
  'AND', 'OR', 'NOT', 'IN', 'NOT IN', 'LIKE', 'NOT LIKE', 'BETWEEN', 'IS NULL', 'IS NOT NULL',
  'AS', 'DISTINCT', 'ALL', 'UNION', 'UNION ALL', 'EXISTS', 'NOT EXISTS',
  'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'TRUNCATE TABLE',
  'ASC', 'DESC', 'NULL', 'TRUE', 'FALSE',
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
  'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'SHOW TABLES', 'SHOW CREATE TABLE', 'DESCRIBE', 'EXPLAIN',
  'PRIMARY KEY', 'FOREIGN KEY', 'REFERENCES', 'INDEX', 'DEFAULT', 'AUTO_INCREMENT', 'UNIQUE',
  'WITH', 'RECURSIVE'
];

// detail/info use lazy getters because this module-level array is evaluated
// before the localized strings are injected into the webview.
const SQL_FUNCTIONS = [
  { label: 'COUNT(*)', apply: 'COUNT(*)', get detail() { return t('sqlConsole.fn.countStar'); }, get info() { return t('sqlConsole.fn.countStarInfo'); } },
  { label: 'COUNT()', apply: snippet('COUNT(${col})'), get detail() { return t('sqlConsole.fn.count'); }, get info() { return t('sqlConsole.fn.countInfo'); } },
  { label: 'SUM()', apply: snippet('SUM(${col})'), get detail() { return t('sqlConsole.fn.sum'); } },
  { label: 'AVG()', apply: snippet('AVG(${col})'), get detail() { return t('sqlConsole.fn.avg'); } },
  { label: 'MIN()', apply: snippet('MIN(${col})'), get detail() { return t('sqlConsole.fn.min'); } },
  { label: 'MAX()', apply: snippet('MAX(${col})'), get detail() { return t('sqlConsole.fn.max'); } },
  { label: 'CONCAT()', apply: snippet('CONCAT(${str1}, ${str2})'), get detail() { return t('sqlConsole.fn.concat'); } },
  { label: 'COALESCE()', apply: snippet('COALESCE(${val1}, ${val2})'), get detail() { return t('sqlConsole.fn.coalesce'); } },
  { label: 'IFNULL()', apply: snippet('IFNULL(${expr1}, ${expr2})'), get detail() { return t('sqlConsole.fn.ifnull'); } },
  { label: 'NOW()', apply: 'NOW()', get detail() { return t('sqlConsole.fn.now'); } },
  { label: 'CURDATE()', apply: 'CURDATE()', get detail() { return t('sqlConsole.fn.curdate'); } },
  { label: 'CURTIME()', apply: 'CURTIME()', get detail() { return t('sqlConsole.fn.curtime'); } },
  { label: 'DATE_FORMAT()', apply: snippet("DATE_FORMAT(${date}, '%Y-%m-%d')"), get detail() { return t('sqlConsole.fn.dateFormat'); } },
  { label: 'DATE_ADD()', apply: snippet('DATE_ADD(${date}, INTERVAL ${num} DAY)'), get detail() { return t('sqlConsole.fn.dateAdd'); } },
  { label: 'DATE_SUB()', apply: snippet('DATE_SUB(${date}, INTERVAL ${num} DAY)'), get detail() { return t('sqlConsole.fn.dateSub'); } },
  { label: 'DATEDIFF()', apply: snippet('DATEDIFF(${date1}, ${date2})'), get detail() { return t('sqlConsole.fn.dateDiff'); } },
  { label: 'TIMESTAMPDIFF()', apply: snippet('TIMESTAMPDIFF(SECOND, ${date1}, ${date2})'), get detail() { return t('sqlConsole.fn.timestampDiff'); } },
  { label: 'SUBSTRING()', apply: snippet('SUBSTRING(${str}, ${pos}, ${len})'), get detail() { return t('sqlConsole.fn.substring'); } },
  { label: 'LENGTH()', apply: snippet('LENGTH(${str})'), get detail() { return t('sqlConsole.fn.length'); } },
  { label: 'CHAR_LENGTH()', apply: snippet('CHAR_LENGTH(${str})'), get detail() { return t('sqlConsole.fn.charLength'); } },
  { label: 'TRIM()', apply: snippet('TRIM(${str})'), get detail() { return t('sqlConsole.fn.trim'); } },
  { label: 'LOWER()', apply: snippet('LOWER(${str})'), get detail() { return t('sqlConsole.fn.lower'); } },
  { label: 'UPPER()', apply: snippet('UPPER(${str})'), get detail() { return t('sqlConsole.fn.upper'); } },
  { label: 'REPLACE()', apply: snippet('REPLACE(${str}, ${from}, ${to})'), get detail() { return t('sqlConsole.fn.replace'); } },
  { label: 'ROUND()', apply: snippet('ROUND(${num}, 2)'), get detail() { return t('sqlConsole.fn.round'); } },
  { label: 'FLOOR()', apply: snippet('FLOOR(${num})'), get detail() { return t('sqlConsole.fn.floor'); } },
  { label: 'CEIL()', apply: snippet('CEIL(${num})'), get detail() { return t('sqlConsole.fn.ceil'); } },
  { label: 'ABS()', apply: snippet('ABS(${num})'), get detail() { return t('sqlConsole.fn.abs'); } },
  { label: 'JSON_EXTRACT()', apply: snippet("JSON_EXTRACT(${json_col}, '$.${path}')"), get detail() { return t('sqlConsole.fn.jsonExtract'); } },
  { label: 'JSON_UNQUOTE()', apply: snippet('JSON_UNQUOTE(${val})'), get detail() { return t('sqlConsole.fn.jsonUnquote'); } },
  { label: 'GROUP_CONCAT()', apply: snippet("GROUP_CONCAT(${col} SEPARATOR ',')"), get detail() { return t('sqlConsole.fn.groupConcat'); } },
  { label: 'ROW_NUMBER()', apply: 'ROW_NUMBER() OVER (ORDER BY )', get detail() { return t('sqlConsole.fn.rowNumber'); } }
];

function buildAllCompletions(): Completion[] {
  const list: Completion[] = [];

  // Table
  if (props.tableName) {
    list.push({
      label: props.tableName,
      type: 'class',
      detail: t('sqlConsole.tableDetail'),
      boost: 90
    });
  }

  // Columns
  for (const col of props.columns ?? []) {
    const detail = col.dataType + (col.comment ? ` · ${col.comment}` : '');
    list.push({
      label: col.name,
      type: 'property',
      detail,
      info: col.comment || undefined,
      boost: 85
    });

    if (props.tableName) {
      list.push({
        label: `${props.tableName}.${col.name}`,
        type: 'property',
        detail,
        boost: 80
      });
    }
  }

  // Keywords
  for (const kw of SQL_KEYWORDS) {
    list.push({
      label: kw,
      type: 'keyword',
      detail: t('sqlConsole.keywordDetail'),
      boost: 70
    });
  }

  // Functions
  for (const fn of SQL_FUNCTIONS) {
    list.push({
      label: fn.label,
      apply: fn.apply,
      type: 'function',
      detail: fn.detail,
      info: fn.info,
      boost: 65
    });
  }

  // Quick Snippets
  if (props.tableName) {
    list.push({
      label: `SELECT * FROM ${props.tableName}`,
      type: 'text',
      detail: t('sqlConsole.quickSelectAll'),
      boost: 95
    });
    list.push({
      label: `SELECT COUNT(*) FROM ${props.tableName}`,
      type: 'text',
      detail: t('sqlConsole.quickCount'),
      boost: 94
    });
    list.push({
      label: `SELECT * FROM ${props.tableName} WHERE `,
      type: 'text',
      detail: t('sqlConsole.quickWhere'),
      boost: 93
    });
    list.push({
      label: `SELECT * FROM ${props.tableName} ORDER BY `,
      type: 'text',
      detail: t('sqlConsole.quickOrderBy'),
      boost: 92
    });
  }

  return list;
}

function customSqlCompletionSource(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/[\w.`*]*/);
  if (!word || (word.from === word.to && !context.explicit)) {
    return null;
  }
  const allCompletions = buildAllCompletions();

  return {
    from: word.from,
    options: allCompletions,
    filter: true,
    validFor: /^[\w.`*]*$/
  };
}

function createCompletionExtension() {
  return autocompletion({
    override: [customSqlCompletionSource],
    activateOnTyping: true,
    closeOnBlur: false,
    icons: true
  });
}

function handleRun(): void {
  if (!editorView || props.loading) return;
  const sql = editorView.state.doc.toString().trim();
  if (sql) {
    emit('execute', sql);
  }
}

function handleFormat(): void {
  if (!editorView) return;
  const current = editorView.state.doc.toString();
  const formatted = formatSqlText(current);
  editorView.dispatch({
    changes: {
      from: 0,
      to: editorView.state.doc.length,
      insert: formatted
    }
  });
  emit('update:modelValue', formatted);
}

function handleClear(): void {
  if (!editorView) return;
  editorView.dispatch({
    changes: {
      from: 0,
      to: editorView.state.doc.length,
      insert: ''
    }
  });
  emit('update:modelValue', '');
}

function setEditorText(text: string): void {
  if (!editorView) return;
  const current = editorView.state.doc.toString();
  if (current !== text) {
    editorView.dispatch({
      changes: {
        from: 0,
        to: editorView.state.doc.length,
        insert: text
      }
    });
  }
}

watch(
  () => props.modelValue,
  (newVal) => {
    setEditorText(newVal);
  }
);

watch(
  () => [props.columns, props.tableName],
  () => {
    if (editorView) {
      editorView.dispatch({
        effects: completionCompartment.reconfigure(createCompletionExtension())
      });
    }
  },
  { deep: true }
);

onMounted(() => {
  if (!editorHost.value) return;

  const runBinding = {
    key: 'Mod-Enter',
    run: () => {
      handleRun();
      return true;
    }
  };

  editorView = new EditorView({
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        sqlLanguage(),
        keymap.of([...defaultKeymap, runBinding]),
        completionCompartment.of(createCompletionExtension()),
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            emit('update:modelValue', update.state.doc.toString());
          }
        })
      ]
    }),
    parent: editorHost.value
  });
});

onBeforeUnmount(() => {
  editorView?.destroy();
  editorView = null;
});
</script>

<template>
  <div class="sql-console-container" :style="{ height: `${consoleHeight}px` }">
    <div class="console-toolbar">
      <div class="console-title">
        <Terminal :size="13" />
        <span>{{ t('sqlConsole.title') }}</span>
        <span class="tip-badge">{{ t('sqlConsole.tip') }}</span>
      </div>
      <div class="toolbar-actions">
        <button
          type="button"
          class="dbx-btn dbx-btn-primary dbx-btn-compact"
          :disabled="loading"
          :title="t('sqlConsole.run')"
          @click="handleRun"
        >
          <Play :size="11" />
          <span>{{ loading ? t('sqlConsole.running') : t('sqlConsole.run') }}</span>
        </button>
        <button
          type="button"
          class="dbx-btn dbx-btn-compact"
          :title="t('sqlConsole.format')"
          @click="handleFormat"
        >
          <Wand2 :size="11" />
          <span>{{ t('sqlConsole.format') }}</span>
        </button>
        <button
          type="button"
          class="dbx-btn dbx-btn-compact"
          :title="t('sqlConsole.clear')"
          @click="handleClear"
        >
          {{ t('sqlConsole.clear') }}
        </button>
        <button
          type="button"
          class="dbx-icon-btn close-btn"
          :title="t('sqlConsole.collapse')"
          @click="emit('close')"
        >
          <X :size="13" />
        </button>
      </div>
    </div>

    <div ref="editorHost" class="console-editor" />
  </div>
</template>

<style scoped>
.sql-console-container {
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--border);
  background: var(--vscode-editor-background, #1e1e1e);
  flex-shrink: 0;
  position: relative;
  box-shadow: inset 0 -4px 12px rgba(0, 0, 0, 0.05);
}

.console-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 32px;
  padding: 0 12px;
  background: color-mix(in srgb, var(--muted) 40%, transparent);
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}

.console-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  color: var(--foreground);
}

.tip-badge {
  font-size: 10px;
  font-weight: normal;
  color: var(--vscode-descriptionForeground, #64748b);
  opacity: 0.8;
  margin-left: 4px;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dbx-btn-compact {
  padding: 2px 8px;
  font-size: 11px;
  height: 22px;
}

.close-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0.6;
}

.close-btn:hover {
  opacity: 1;
}

.console-editor {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: var(--vscode-editor-font-size, 12px);
}

:deep(.cm-editor) {
  height: 100%;
}

:deep(.cm-scroller) {
  overflow: auto;
  font-family: inherit;
}

:deep(.cm-content) {
  padding: 8px 12px;
}

:deep(.cm-tooltip-autocomplete) {
  background: var(--vscode-dropdown-background, #1e1e1e);
  border: 1px solid var(--vscode-dropdown-border, #3c3c3c);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  font-size: 12px;
}

:deep(.cm-tooltip-autocomplete ul li) {
  padding: 3px 8px;
}

:deep(.cm-tooltip-autocomplete ul li[aria-selected]) {
  background: var(--vscode-list-activeSelectionBackground, #04395e);
  color: var(--vscode-list-activeSelectionForeground, #ffffff);
}
</style>
