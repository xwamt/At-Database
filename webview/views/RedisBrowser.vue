<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import DbxDataGrid, { type DbxGridResult } from '../components/dbx/DbxDataGrid.vue';
import {
  useRedisBrowserStore,
  type RedisKeyDetailState,
  type RedisValueType
} from '../stores/redisBrowser';
import '../theme/ide-variables.css';
import { base64ToHexDump } from '../utils/redisHexDump';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

interface BridgeApi {
  on(type: string, handler: (payload: unknown) => void): () => void;
  setState<T>(state: T): void;
  getState<T>(): T | undefined;
}

const props = defineProps<{
  vscode: VsCodeApi;
  bridge: BridgeApi;
  panelId: string;
  connectionId: string;
  connectionLabel: string;
  initialKey?: string;
}>();

const store = useRedisBrowserStore();
const patternInput = ref('*');
const editStringValue = ref('');
const editHashFields = ref<Array<{ field: string; value: string }>>([]);
const editTtlSeconds = ref('');
let unsubscribeScan: (() => void) | null = null;
let unsubscribeDetail: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;

const hasMoreKeys = computed(() => store.cursor !== '0');
const canEdit = computed(
  () =>
    store.detail?.display !== 'base64' &&
    (store.detail?.keyType === 'string' || store.detail?.keyType === 'hash')
);
const showTruncatedWarning = computed(() => Boolean(store.detail?.truncated));
const isBinaryString = computed(
  () => store.detail?.keyType === 'string' && store.detail.display === 'base64'
);
const binaryHexRows = computed(() => {
  if (!isBinaryString.value || typeof store.detail?.value !== 'string') {
    return [];
  }
  return base64ToHexDump(store.detail.value);
});

const usesDataGrid = computed(() => {
  const detail = store.detail;
  if (!detail) {
    return false;
  }
  if (detail.keyType === 'string') {
    return isBinaryString.value;
  }
  return ['hash', 'list', 'set', 'zset', 'stream'].includes(detail.keyType);
});

const gridResult = computed((): DbxGridResult | null => {
  const detail = store.detail;
  if (!detail) {
    return null;
  }

  if (detail.keyType === 'string' && isBinaryString.value) {
    return {
      columns: [
        { name: 'offset', dataType: 'string' },
        { name: 'hex', dataType: 'binary' },
        { name: 'ascii', dataType: 'string' }
      ],
      rows: binaryHexRows.value.map((row) => ({
        offset: row.offset.toString(16).padStart(8, '0'),
        hex: row.hex,
        ascii: row.ascii
      })),
      totalCount: binaryHexRows.value.length
    };
  }

  if (detail.keyType === 'hash') {
    return {
      columns: [
        { name: 'field', dataType: 'string' },
        { name: 'value', dataType: 'string' }
      ],
      rows: editHashFields.value.map((entry) => ({
        field: entry.field,
        value: entry.value
      })),
      totalCount: editHashFields.value.length
    };
  }

  if (detail.keyType === 'list' || detail.keyType === 'set') {
    const rows = asIndexedRows(detail.value);
    return {
      columns: [
        { name: 'index', dataType: 'int' },
        { name: 'value', dataType: 'string' }
      ],
      rows: rows.map((row) => ({ index: row.index, value: row.text })),
      totalCount: rows.length
    };
  }

  if (detail.keyType === 'zset') {
    const rows = asZsetEntries(detail.value);
    return {
      columns: [
        { name: 'member', dataType: 'string' },
        { name: 'score', dataType: 'float' }
      ],
      rows: rows.map((entry) => ({ member: entry.member, score: entry.score })),
      totalCount: rows.length
    };
  }

  if (detail.keyType === 'stream') {
    const rows = asStreamEntries(detail.value);
    return {
      columns: [
        { name: 'id', dataType: 'string' },
        { name: 'fields', dataType: 'json' }
      ],
      rows: rows.map((entry) => ({
        id: entry.id,
        fields: formatStreamFields(entry.fields)
      })),
      totalCount: rows.length
    };
  }

  return null;
});

const gridEditable = computed(
  () => canEdit.value && store.detail?.keyType === 'hash'
);

const ttlDisplay = computed(() => {
  const ttl = store.detail?.ttl;
  if (ttl === undefined) {
    return '';
  }
  if (ttl === -1) {
    return 'No expiry';
  }
  if (ttl === -2) {
    return 'Key missing';
  }
  return `${ttl}s remaining`;
});

const hasUnsavedChanges = computed(() => {
  if (!store.detail) {
    return false;
  }
  if (store.detail.keyType === 'string') {
    return editStringValue.value !== String(store.detail.value ?? '');
  }
  if (store.detail.keyType === 'hash') {
    const original = normalizeHashFields(store.detail);
    if (original.length !== editHashFields.value.length) {
      return true;
    }
    return original.some(
      (entry, index) =>
        entry.field !== editHashFields.value[index]?.field ||
        entry.value !== editHashFields.value[index]?.value
    );
  }
  return false;
});

function normalizeHashFields(detail: RedisKeyDetailState): Array<{ field: string; value: string }> {
  if (detail.keyType !== 'hash' || typeof detail.value !== 'object' || detail.value === null) {
    return [];
  }
  return Object.entries(detail.value as Record<string, string>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([field, value]) => ({ field, value: String(value ?? '') }));
}

function syncEditorsFromDetail(): void {
  const detail = store.detail;
  if (!detail) {
    editStringValue.value = '';
    editHashFields.value = [];
    editTtlSeconds.value = '';
    return;
  }

  if (detail.keyType === 'string') {
    editStringValue.value = String(detail.value ?? '');
    editHashFields.value = [];
  } else if (detail.keyType === 'hash') {
    editStringValue.value = '';
    editHashFields.value = normalizeHashFields(detail);
  } else {
    editStringValue.value = '';
    editHashFields.value = [];
  }

  if (detail.ttl >= 0) {
    editTtlSeconds.value = String(detail.ttl);
  } else if (detail.ttl === -1) {
    editTtlSeconds.value = '';
  } else {
    editTtlSeconds.value = '';
  }
}

function scanKeys(resetKeys: boolean): void {
  store.setPattern(patternInput.value.trim() || '*');
  store.startScan(resetKeys);
  props.vscode.postMessage({
    type: 'redisScan',
    panelId: store.panelId,
    connectionId: store.connectionId,
    pattern: store.pattern,
    cursor: resetKeys ? '0' : store.cursor
  });
}

function loadMoreKeys(): void {
  store.startScan(false);
  props.vscode.postMessage({
    type: 'redisScan',
    panelId: store.panelId,
    connectionId: store.connectionId,
    pattern: store.pattern,
    cursor: store.cursor
  });
}

function loadKey(key: string): void {
  store.startKeyLoad(key);
  props.vscode.postMessage({
    type: 'redisGet',
    panelId: store.panelId,
    connectionId: store.connectionId,
    key
  });
}

function saveValue(): void {
  if (!store.detail || !canEdit.value) {
    return;
  }

  store.loading = true;
  store.error = '';

  if (store.detail.keyType === 'string') {
    props.vscode.postMessage({
      type: 'redisSet',
      panelId: store.panelId,
      connectionId: store.connectionId,
      key: store.detail.key,
      keyType: 'string',
      value: editStringValue.value
    });
    return;
  }

  const hashValue: Record<string, string> = {};
  for (const entry of editHashFields.value) {
    hashValue[entry.field] = entry.value;
  }
  props.vscode.postMessage({
    type: 'redisSet',
    panelId: store.panelId,
    connectionId: store.connectionId,
    key: store.detail.key,
    keyType: 'hash',
    value: hashValue
  });
}

function saveTtl(): void {
  if (!store.detail) {
    return;
  }

  const seconds = Number(editTtlSeconds.value);
  if (!Number.isFinite(seconds) || seconds < 0) {
    store.error = 'TTL must be a non-negative number of seconds';
    return;
  }

  store.loading = true;
  store.error = '';
  props.vscode.postMessage({
    type: 'redisSetTtl',
    panelId: store.panelId,
    connectionId: store.connectionId,
    key: store.detail.key,
    seconds
  });
}

function deleteKey(): void {
  if (!store.detail) {
    return;
  }

  const key = store.detail.key;
  props.vscode.postMessage({
    type: 'redisDelete',
    panelId: store.panelId,
    connectionId: store.connectionId,
    key
  });
  store.removeKey(key);
}

function handleGridCellUpdate(payload: {
  rowIndex: number;
  column: string;
  value: string;
}): void {
  if (store.detail?.keyType !== 'hash' || payload.column !== 'value') {
    return;
  }
  const row = editHashFields.value[payload.rowIndex];
  if (row) {
    row.value = payload.value;
  }
}

function formatKeyType(keyType: RedisValueType | undefined): string {
  return keyType ?? 'unknown';
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
}

function asZsetEntries(value: unknown): Array<{ member: string; score: number }> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry) => {
    const item = entry as { member?: unknown; score?: unknown };
    return {
      member: String(item.member ?? ''),
      score: Number(item.score ?? 0)
    };
  });
}

function asStreamEntries(
  value: unknown
): Array<{ id: string; fields: Record<string, string> }> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry) => {
    const item = entry as { id?: unknown; fields?: Record<string, unknown> };
    const fields: Record<string, string> = {};
    for (const [field, fieldValue] of Object.entries(item.fields ?? {})) {
      fields[field] = String(fieldValue ?? '');
    }
    return {
      id: String(item.id ?? ''),
      fields
    };
  });
}

function asIndexedRows(value: unknown): Array<{ index: number; text: string }> {
  return asStringList(value).map((text, index) => ({ index, text }));
}

function formatStreamFields(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([field, value]) => `${field}=${value}`)
    .join(', ');
}

onMounted(() => {
  const persisted = props.bridge.getState<{ pattern?: string }>();
  store.initialize({
    panelId: props.panelId,
    connectionId: props.connectionId,
    connectionLabel: props.connectionLabel,
    pattern: persisted?.pattern ?? '*'
  });
  patternInput.value = store.pattern;

  unsubscribeScan = props.bridge.on('redisScanResult', (payload) => {
    const message = payload as { panelId?: string; keys?: string[]; cursor?: string };
    if (!message.panelId || !Array.isArray(message.keys) || message.cursor === undefined) {
      return;
    }
    store.applyScanResult({
      panelId: message.panelId,
      keys: message.keys,
      cursor: String(message.cursor)
    });
  });

  unsubscribeDetail = props.bridge.on('redisKeyDetail', (payload) => {
    const message = payload as {
      panelId?: string;
      key?: string;
      keyType?: RedisValueType;
      value?: unknown;
      ttl?: number;
      truncated?: boolean;
      display?: 'text' | 'base64';
      byteLength?: number;
    };
    if (!message.panelId || !message.key || !message.keyType) {
      return;
    }
    store.applyKeyDetail({
      panelId: message.panelId,
      key: message.key,
      keyType: message.keyType,
      value: message.value,
      ttl: Number(message.ttl ?? -1),
      truncated: Boolean(message.truncated),
      display: message.display,
      byteLength: message.byteLength
    });
  });

  unsubscribeError = props.bridge.on('redisError', (payload) => {
    const message = payload as { panelId?: string; message?: string };
    if (!message.panelId) {
      return;
    }
    store.applyError({
      panelId: message.panelId,
      message: String(message.message ?? 'Unknown error')
    });
  });

  scanKeys(true);
  if (props.initialKey) {
    loadKey(props.initialKey);
  }
});

watch(
  () => store.detail,
  () => {
    syncEditorsFromDetail();
  }
);

watch(
  () => patternInput.value,
  (nextPattern) => {
    props.bridge.setState({ pattern: nextPattern });
  }
);

onBeforeUnmount(() => {
  unsubscribeScan?.();
  unsubscribeDetail?.();
  unsubscribeError?.();
});
</script>

<template>
  <div class="redis-browser-root">
    <header class="redis-header">
      <span class="dbx-badge-redis">Redis</span>
      <span class="dbx-chip">{{ store.connectionLabel }}</span>
      <span class="dbx-chip dbx-chip-muted">{{ store.keys.length }} keys</span>
      <label class="pattern-inline">
        <span class="pattern-label">Pattern</span>
        <input
          v-model="patternInput"
          class="pattern-input"
          type="text"
          spellcheck="false"
          @keydown.enter="scanKeys(true)"
        />
      </label>
      <button type="button" class="dbx-btn dbx-btn-primary" :disabled="store.loading" @click="scanKeys(true)">
        Refresh
      </button>
      <template v-if="store.detail">
        <span class="dbx-chip">{{ store.detail.key }}</span>
        <span class="dbx-chip dbx-chip-muted">{{ formatKeyType(store.detail.keyType) }}</span>
        <span v-if="isBinaryString" class="dbx-chip dbx-chip-muted">
          binary {{ store.detail.byteLength ?? 0 }} bytes
        </span>
        <span class="dbx-chip dbx-chip-muted">{{ ttlDisplay }}</span>
        <input
          v-model="editTtlSeconds"
          class="ttl-input"
          type="number"
          min="0"
          placeholder="TTL"
        />
        <button type="button" class="dbx-btn" :disabled="store.loading" @click="saveTtl">TTL</button>
      </template>
      <span class="header-spacer" />
      <button
        v-if="canEdit"
        type="button"
        class="dbx-btn dbx-btn-primary"
        :disabled="store.loading || !hasUnsavedChanges"
        @click="saveValue"
      >
        Save
      </button>
      <button
        v-if="store.detail"
        type="button"
        class="dbx-btn"
        :disabled="store.loading"
        @click="deleteKey"
      >
        Delete
      </button>
      <span v-if="store.error" class="header-error">{{ store.error }}</span>
    </header>

    <div class="redis-split">
      <aside class="keys-panel">
        <div class="keys-list">
          <button
            v-for="key in store.keys"
            :key="key"
            type="button"
            class="key-item"
            :class="{ selected: key === store.selectedKey }"
            @click="loadKey(key)"
          >
            {{ key }}
          </button>
          <p v-if="!store.keys.length && !store.loading" class="keys-empty">No keys found</p>
          <p v-if="store.loading && !store.keys.length" class="keys-empty">Loading keys…</p>
        </div>
        <div v-if="hasMoreKeys" class="keys-footer">
          <button type="button" class="dbx-btn" :disabled="store.loading" @click="loadMoreKeys">
            Load more
          </button>
        </div>
      </aside>

      <section class="detail-panel">
        <p v-if="showTruncatedWarning" class="truncated-warning">
          Value too large — display truncated. Saving may overwrite with visible content only.
        </p>
        <div v-if="store.loading && !store.detail" class="detail-state">Loading key…</div>
        <div v-else-if="!store.detail" class="detail-state">Select a key to inspect its value.</div>
        <DbxDataGrid
          v-else-if="usesDataGrid"
          class="redis-value-grid"
          :result="gridResult"
          :loading="store.loading"
          :error-message="store.error"
          :editable="gridEditable"
          edit-mode="immediate"
          :show-edit-actions="false"
          table-name=""
          :primary-key-columns="['field']"
          context="table"
          @update-cell="handleGridCellUpdate"
        />
        <textarea
          v-else-if="store.detail.keyType === 'string'"
          v-model="editStringValue"
          class="value-textarea"
          :readonly="!canEdit"
          spellcheck="false"
        />
      </section>
    </div>
  </div>
</template>

<style scoped>
.redis-browser-root {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
  background: var(--background);
  color: var(--foreground);
}

.redis-header {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 80%, transparent);
  flex-shrink: 0;
  font-size: 12px;
  flex-wrap: wrap;
  min-height: 36px;
  height: auto;
  padding-top: 6px;
  padding-bottom: 6px;
}

.header-spacer {
  flex: 1;
}

.pattern-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pattern-label {
  color: var(--muted-foreground);
  font-size: 12px;
}

.pattern-input,
.ttl-input {
  height: 20px;
  min-width: 120px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--secondary);
  color: var(--foreground);
  font-size: 12px;
  padding: 0 8px;
  font-family: var(--font-mono);
}

.ttl-input {
  width: 72px;
  min-width: 72px;
}

.header-error {
  color: var(--destructive);
  font-size: 12px;
}

.redis-split {
  display: grid;
  grid-template-columns: minmax(220px, 28%) minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.keys-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--border);
  background: var(--background);
}

.keys-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.key-item {
  display: block;
  width: 100%;
  border: none;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  background: transparent;
  color: var(--foreground);
  text-align: left;
  padding: 6px 10px;
  font-size: 12px;
  cursor: pointer;
  font-family: var(--font-mono);
}

.key-item:hover {
  background: var(--accent);
}

.key-item.selected {
  background: var(--vscode-list-activeSelectionBackground, var(--accent));
  color: var(--vscode-list-activeSelectionForeground, var(--accent-foreground));
}

.keys-empty {
  margin: 0;
  padding: 12px 10px;
  font-size: 12px;
  color: var(--muted-foreground);
}

.keys-footer {
  padding: 8px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

.detail-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: var(--background);
}

.detail-state {
  padding: 16px;
  font-size: 12px;
  color: var(--muted-foreground);
}

.truncated-warning {
  margin: 0;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--vscode-editorWarning-foreground, #cca700);
  background: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 12%, transparent);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.redis-value-grid {
  flex: 1;
  min-height: 0;
}

.value-textarea {
  flex: 1;
  min-height: 0;
  margin: 0;
  border: 0;
  border-top: 1px solid var(--border);
  border-radius: 0;
  background: var(--secondary);
  color: var(--foreground);
  padding: 12px;
  resize: none;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  box-sizing: border-box;
  outline: none;
}
</style>
