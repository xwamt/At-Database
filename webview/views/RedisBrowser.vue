<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  useRedisBrowserStore,
  type RedisKeyDetailState,
  type RedisValueType
} from '../stores/redisBrowser';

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
  () => store.detail?.keyType === 'string' || store.detail?.keyType === 'hash'
);
const showTruncatedWarning = computed(() => Boolean(store.detail?.truncated));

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
      truncated: Boolean(message.truncated)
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
  <main class="redis-browser-root dbx-surface">
    <header class="redis-toolbar dbx-border">
      <span class="connection-label">{{ store.connectionLabel }}</span>
      <label class="pattern-field">
        <span class="field-label">Pattern</span>
        <input
          v-model="patternInput"
          class="dbx-input pattern-input"
          type="text"
          spellcheck="false"
          @keydown.enter="scanKeys(true)"
        />
      </label>
      <button class="dbx-button primary" :disabled="store.loading" @click="scanKeys(true)">
        Refresh
      </button>
      <div v-if="store.detail" class="ttl-controls">
        <span class="ttl-display">{{ ttlDisplay }}</span>
        <input
          v-model="editTtlSeconds"
          class="dbx-input ttl-input"
          type="number"
          min="0"
          placeholder="TTL seconds"
        />
        <button class="dbx-button" :disabled="store.loading" @click="saveTtl">Apply TTL</button>
      </div>
      <span v-if="store.error" class="toolbar-error">{{ store.error }}</span>
    </header>

    <section class="redis-body">
      <aside class="keys-panel dbx-border">
        <div class="keys-header">
          <span class="keys-title">Keys</span>
          <span class="keys-count">{{ store.keys.length }}</span>
        </div>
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
        <button
          v-if="hasMoreKeys"
          type="button"
          class="dbx-button load-more"
          :disabled="store.loading"
          @click="loadMoreKeys"
        >
          Load more
        </button>
      </aside>

      <section class="detail-panel">
        <div v-if="!store.detail && !store.loading" class="detail-empty">
          Select a key to inspect its value.
        </div>
        <div v-else-if="store.loading && !store.detail" class="detail-empty">Loading key…</div>
        <template v-else-if="store.detail">
          <header class="detail-header dbx-border">
            <div class="detail-meta">
              <span class="detail-key">{{ store.detail.key }}</span>
              <span class="type-badge">{{ formatKeyType(store.detail.keyType) }}</span>
            </div>
            <div class="detail-actions">
              <button
                v-if="canEdit"
                class="dbx-button primary"
                :disabled="store.loading || !hasUnsavedChanges"
                @click="saveValue"
              >
                Save
              </button>
              <button class="dbx-button danger" :disabled="store.loading" @click="deleteKey">
                Delete
              </button>
            </div>
          </header>

          <p v-if="showTruncatedWarning" class="truncated-warning">
            Value too large — display truncated. Saving may overwrite with visible content only.
          </p>

          <div v-if="store.detail.keyType === 'string'" class="value-panel">
            <textarea
              v-model="editStringValue"
              class="dbx-input value-textarea"
              :readonly="!canEdit"
              spellcheck="false"
            />
          </div>

          <div v-else-if="store.detail.keyType === 'hash'" class="value-panel">
            <table class="hash-table">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(entry, index) in editHashFields" :key="entry.field">
                  <td class="hash-field">{{ entry.field }}</td>
                  <td>
                    <input v-model="editHashFields[index].value" class="dbx-input hash-value-input" />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-else-if="store.detail.keyType === 'list'" class="value-panel">
            <ol class="readonly-list">
              <li v-for="(entry, index) in asStringList(store.detail.value)" :key="index">
                {{ entry }}
              </li>
            </ol>
          </div>

          <div v-else-if="store.detail.keyType === 'set'" class="value-panel">
            <ul class="readonly-list">
              <li v-for="(entry, index) in asStringList(store.detail.value)" :key="index">
                {{ entry }}
              </li>
            </ul>
          </div>

          <div v-else-if="store.detail.keyType === 'zset'" class="value-panel">
            <table class="readonly-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Score</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="entry in asZsetEntries(store.detail.value)" :key="entry.member">
                  <td>{{ entry.member }}</td>
                  <td>{{ entry.score }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-else-if="store.detail.keyType === 'stream'" class="value-panel">
            <table class="readonly-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Fields</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="entry in asStreamEntries(store.detail.value)" :key="entry.id">
                  <td>{{ entry.id }}</td>
                  <td>{{ formatStreamFields(entry.fields) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </section>
    </section>
  </main>
</template>

<style scoped>
.redis-browser-root {
  height: 100vh;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
}

.redis-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--atdb-border);
  padding: 8px;
}

.connection-label {
  font-weight: 600;
  font-size: 13px;
}

.pattern-field {
  display: flex;
  align-items: center;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  opacity: 0.8;
}

.pattern-input {
  width: min(240px, 30vw);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
}

.ttl-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.ttl-display {
  font-size: 12px;
  opacity: 0.85;
}

.ttl-input {
  width: 120px;
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
}

.toolbar-error {
  color: var(--vscode-errorForeground, #f48771);
  font-size: 12px;
}

.redis-body {
  display: grid;
  grid-template-columns: minmax(220px, 32%) minmax(0, 1fr);
  min-height: 0;
}

.keys-panel {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  border-right: 1px solid var(--atdb-border);
  min-height: 0;
}

.keys-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid var(--atdb-border);
}

.keys-title {
  font-size: 12px;
  font-weight: 600;
}

.keys-count {
  font-size: 11px;
  opacity: 0.75;
}

.keys-list {
  overflow: auto;
  min-height: 0;
}

.key-item {
  display: block;
  width: 100%;
  border: none;
  border-bottom: 1px solid color-mix(in srgb, var(--atdb-border) 50%, transparent);
  background: transparent;
  color: var(--atdb-fg);
  text-align: left;
  padding: 7px 10px;
  font-size: 12px;
  cursor: pointer;
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
}

.key-item:hover {
  background: var(--atdb-list-hover, var(--atdb-row-alt));
}

.key-item.selected {
  background: var(--vscode-list-activeSelectionBackground, rgba(128, 128, 128, 0.2));
  color: var(--vscode-list-activeSelectionForeground, var(--atdb-fg));
}

.keys-empty {
  margin: 0;
  padding: 12px 10px;
  font-size: 12px;
  opacity: 0.75;
}

.load-more {
  margin: 8px;
}

.detail-panel {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  min-height: 0;
  min-width: 0;
}

.detail-empty {
  padding: 16px;
  font-size: 12px;
  opacity: 0.8;
}

.detail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--atdb-border);
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.detail-key {
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.type-badge {
  border: 1px solid var(--atdb-border);
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
  text-transform: uppercase;
}

.detail-actions {
  display: flex;
  gap: 8px;
}

.truncated-warning {
  margin: 0;
  padding: 8px 10px;
  font-size: 12px;
  color: var(--vscode-editorWarning-foreground, #cca700);
  background: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 12%, transparent);
}

.value-panel {
  overflow: auto;
  min-height: 0;
  padding: 10px;
}

.value-textarea {
  width: 100%;
  min-height: calc(100vh - 180px);
  border-radius: 6px;
  padding: 10px;
  resize: vertical;
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
  font-size: 12px;
  line-height: 1.5;
  box-sizing: border-box;
}

.hash-table,
.readonly-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.hash-table th,
.hash-table td,
.readonly-table th,
.readonly-table td {
  border: 1px solid var(--atdb-border);
  padding: 6px 8px;
  text-align: left;
  vertical-align: top;
}

.hash-table th,
.readonly-table th {
  background: var(--atdb-header-bg);
}

.hash-field {
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
  white-space: nowrap;
}

.hash-value-input {
  width: 100%;
  border-radius: 4px;
  padding: 4px 6px;
  font-size: 12px;
  box-sizing: border-box;
}

.readonly-list {
  margin: 0;
  padding-left: 20px;
  font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
  font-size: 12px;
}

.readonly-list li + li {
  margin-top: 4px;
}

.dbx-button {
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.dbx-button.primary {
  background: var(--atdb-button-bg);
  color: var(--atdb-button-fg);
}

.dbx-button.danger {
  border-color: var(--vscode-errorForeground, #f48771);
  color: var(--vscode-errorForeground, #f48771);
}

.dbx-button:disabled {
  opacity: 0.65;
  cursor: default;
}
</style>
