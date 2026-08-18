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

const SQL_FUNCTIONS = [
  { label: 'COUNT(*)', apply: 'COUNT(*)', detail: '聚合计数', info: '返回匹配指定条件的行数' },
  { label: 'COUNT()', apply: snippet('COUNT(${col})'), detail: '聚合计数', info: '返回非空值的行数' },
  { label: 'SUM()', apply: snippet('SUM(${col})'), detail: '求和函数' },
  { label: 'AVG()', apply: snippet('AVG(${col})'), detail: '平均值' },
  { label: 'MIN()', apply: snippet('MIN(${col})'), detail: '最小值' },
  { label: 'MAX()', apply: snippet('MAX(${col})'), detail: '最大值' },
  { label: 'CONCAT()', apply: snippet('CONCAT(${str1}, ${str2})'), detail: '字符串连接' },
  { label: 'COALESCE()', apply: snippet('COALESCE(${val1}, ${val2})'), detail: '返回首个非空值' },
  { label: 'IFNULL()', apply: snippet('IFNULL(${expr1}, ${expr2})'), detail: '空值替代' },
  { label: 'NOW()', apply: 'NOW()', detail: '当前日期时间' },
  { label: 'CURDATE()', apply: 'CURDATE()', detail: '当前日期' },
  { label: 'CURTIME()', apply: 'CURTIME()', detail: '当前时间' },
  { label: 'DATE_FORMAT()', apply: snippet("DATE_FORMAT(${date}, '%Y-%m-%d')"), detail: '日期格式化' },
  { label: 'DATE_ADD()', apply: snippet('DATE_ADD(${date}, INTERVAL ${num} DAY)'), detail: '日期相加' },
  { label: 'DATE_SUB()', apply: snippet('DATE_SUB(${date}, INTERVAL ${num} DAY)'), detail: '日期相减' },
  { label: 'DATEDIFF()', apply: snippet('DATEDIFF(${date1}, ${date2})'), detail: '计算日期间隔天数' },
  { label: 'TIMESTAMPDIFF()', apply: snippet('TIMESTAMPDIFF(SECOND, ${date1}, ${date2})'), detail: '计算时间差' },
  { label: 'SUBSTRING()', apply: snippet('SUBSTRING(${str}, ${pos}, ${len})'), detail: '截取子字符串' },
  { label: 'LENGTH()', apply: snippet('LENGTH(${str})'), detail: '字符串字节长度' },
  { label: 'CHAR_LENGTH()', apply: snippet('CHAR_LENGTH(${str})'), detail: '字符串字符数' },
  { label: 'TRIM()', apply: snippet('TRIM(${str})'), detail: '去除两端空格' },
  { label: 'LOWER()', apply: snippet('LOWER(${str})'), detail: '转小写' },
  { label: 'UPPER()', apply: snippet('UPPER(${str})'), detail: '转大写' },
  { label: 'REPLACE()', apply: snippet('REPLACE(${str}, ${from}, ${to})'), detail: '字符串替换' },
  { label: 'ROUND()', apply: snippet('ROUND(${num}, 2)'), detail: '四舍五入' },
  { label: 'FLOOR()', apply: snippet('FLOOR(${num})'), detail: '向下取整' },
  { label: 'CEIL()', apply: snippet('CEIL(${num})'), detail: '向上取整' },
  { label: 'ABS()', apply: snippet('ABS(${num})'), detail: '绝对值' },
  { label: 'JSON_EXTRACT()', apply: snippet("JSON_EXTRACT(${json_col}, '$.${path}')"), detail: '提取 JSON 字段' },
  { label: 'JSON_UNQUOTE()', apply: snippet('JSON_UNQUOTE(${val})'), detail: '去除 JSON 引号' },
  { label: 'GROUP_CONCAT()', apply: snippet("GROUP_CONCAT(${col} SEPARATOR ',')"), detail: '分组聚合拼接' },
  { label: 'ROW_NUMBER()', apply: 'ROW_NUMBER() OVER (ORDER BY )', detail: '窗口行号' }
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
