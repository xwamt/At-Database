<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import DbxDataGrid, { type DbxGridResult } from '../components/dbx/DbxDataGrid.vue';
import {
  useRedisBrowserStore,
  type RedisKeyDetailState,
  type RedisValueType,
  type RedisPubSubMessagePayload
} from '../stores/redisBrowser';
import { t } from '../i18n';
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

// Stream XADD modal state
const showXaddModal = ref(false);
const xaddEntryId = ref('*');
const xaddFields = ref<Array<{ field: string; value: string }>>([{ field: '', value: '' }]);
const xaddMaxlen = ref<number | ''>('');
const xaddApproximate = ref(true);

// Pub/Sub state
const newSubscribeChannel = ref('');
const newSubscribePattern = ref('');
const publishChannel = ref('');
const publishMessage = ref('');
const pubSubStatus = ref('');

let unsubscribeScan: (() => void) | null = null;
let unsubscribeDetail: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;
let unsubscribePubSubMessage: (() => void) | null = null;
let unsubscribePublishResult: (() => void) | null = null;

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
        { name: 'timestamp', dataType: 'string' },
        { name: 'fields', dataType: 'json' }
      ],
      rows: rows.map((entry) => ({
        id: entry.id,
        timestamp: formatStreamTimestamp(entry.id),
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
    return t('redisBrowser.noExpiry');
  }
  if (ttl === -2) {
    return t('redisBrowser.keyMissing');
  }
  return `${ttl}s`;
});

function scanKeys(reset: boolean): void {
  store.startScan(reset);
  props.vscode.postMessage({
    type: 'redisScan',
    panelId: props.panelId,
    connectionId: props.connectionId,
    pattern: store.pattern,
    cursor: reset ? '0' : store.cursor
  });
}

function selectKey(key: string): void {
  store.startKeyLoad(key);
  props.vscode.postMessage({
    type: 'redisGet',
    panelId: props.panelId,
    connectionId: props.connectionId,
    key
  });
}

function reloadCurrentKey(): void {
  if (store.selectedKey) {
    selectKey(store.selectedKey);
  }
}

function saveValue(): void {
  const detail = store.detail;
  if (!detail || !canEdit.value) {
    return;
  }

  const payloadValue =
    detail.keyType === 'hash'
      ? Object.fromEntries(
          editHashFields.value
            .filter((item) => item.field.trim() !== '')
            .map((item) => [item.field, item.value])
        )
      : editStringValue.value;

  props.vscode.postMessage({
    type: 'redisSet',
    panelId: props.panelId,
    connectionId: props.connectionId,
    key: detail.key,
    keyType: detail.keyType,
    value: payloadValue
  });
}

function applyTtl(): void {
  const detail = store.detail;
  const rawSeconds = editTtlSeconds.value.trim();
  if (!detail || rawSeconds === '') {
    return;
  }

  const seconds = Number(rawSeconds);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return;
  }

  props.vscode.postMessage({
    type: 'redisSetTtl',
    panelId: props.panelId,
    connectionId: props.connectionId,
    key: detail.key,
    seconds
  });
  editTtlSeconds.value = '';
}

function deleteCurrentKey(): void {
  const detail = store.detail;
  if (!detail) {
    return;
  }

  props.vscode.postMessage({
    type: 'redisDelete',
    panelId: props.panelId,
    connectionId: props.connectionId,
    key: detail.key
  });
  store.removeKey(detail.key);
}

function onPatternSubmit(): void {
  store.setPattern(patternInput.value.trim() || '*');
  props.bridge.setState({ pattern: store.pattern });
  scanKeys(true);
}

function addHashField(): void {
  editHashFields.value.push({ field: '', value: '' });
}

function removeHashField(index: number): void {
  editHashFields.value.splice(index, 1);
}

function addXaddField(): void {
  xaddFields.value.push({ field: '', value: '' });
}

function removeXaddField(index: number): void {
  xaddFields.value.splice(index, 1);
}

function submitXadd(): void {
  const detail = store.detail;
  if (!detail || detail.keyType !== 'stream') {
    return;
  }

  const record: Record<string, string> = {};
  for (const item of xaddFields.value) {
    if (item.field.trim() !== '') {
      record[item.field.trim()] = item.value;
    }
  }

  if (Object.keys(record).length === 0) {
    return;
  }

  props.vscode.postMessage({
    type: 'redisXadd',
    panelId: props.panelId,
    connectionId: props.connectionId,
    key: detail.key,
    fields: record,
    entryId: xaddEntryId.value.trim() || '*',
    trim:
      typeof xaddMaxlen.value === 'number' && xaddMaxlen.value > 0
        ? { maxlen: xaddMaxlen.value, approximate: xaddApproximate.value }
        : undefined
  });

  showXaddModal.value = false;
  xaddFields.value = [{ field: '', value: '' }];
  xaddEntryId.value = '*';
}

function subscribeChannel(): void {
  const channel = newSubscribeChannel.value.trim();
  if (!channel) {
    return;
  }
  props.vscode.postMessage({
    type: 'redisPubSubSubscribe',
    panelId: props.panelId,
    connectionId: props.connectionId,
    channel
  });
  store.addSubscribedChannel(channel);
  newSubscribeChannel.value = '';
}

function unsubscribeChannel(channel: string): void {
  props.vscode.postMessage({
    type: 'redisPubSubUnsubscribe',
    panelId: props.panelId,
    connectionId: props.connectionId,
    channel
  });
  store.removeSubscribedChannel(channel);
}

function subscribePattern(): void {
  const pat = newSubscribePattern.value.trim();
  if (!pat) {
    return;
  }
  props.vscode.postMessage({
    type: 'redisPubSubPsubscribe',
    panelId: props.panelId,
    connectionId: props.connectionId,
    pattern: pat
  });
  store.addSubscribedPattern(pat);
  newSubscribePattern.value = '';
}

function unsubscribePattern(pat: string): void {
  props.vscode.postMessage({
    type: 'redisPubSubPunsubscribe',
    panelId: props.panelId,
    connectionId: props.connectionId,
    pattern: pat
  });
  store.removeSubscribedPattern(pat);
}

function submitPublish(): void {
  const channel = publishChannel.value.trim();
  const message = publishMessage.value;
  if (!channel) {
    return;
  }
  props.vscode.postMessage({
    type: 'redisPubSubPublish',
    panelId: props.panelId,
    connectionId: props.connectionId,
    channel,
    message
  });
  publishMessage.value = '';
}

function formatStreamTimestamp(id: string): string {
  const ms = parseInt(id.split('-')[0] ?? '', 10);
  if (isNaN(ms)) {
    return '';
  }
  return new Date(ms).toLocaleTimeString();
}

function formatPubSubTime(ts: number): string {
  return new Date(ts).toLocaleTimeString();
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry) => String(entry ?? ''));
}

function asZsetEntries(
  value: unknown
): Array<{ member: string; score: number }> {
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

  // Initialize PubSub listener
  props.vscode.postMessage({
    type: 'redisPubSubInit',
    panelId: props.panelId,
    connectionId: props.connectionId
  });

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

  unsubscribePubSubMessage = props.bridge.on('redisPubSubMessage', (payload) => {
    const message = payload as { panelId?: string; payload?: RedisPubSubMessagePayload };
    if (!message.panelId || message.panelId !== props.panelId || !message.payload) {
      return;
    }
    store.addPubSubMessage(message.payload);
  });

  unsubscribePublishResult = props.bridge.on('redisPubSubPublishResult', (payload) => {
    const message = payload as { panelId?: string; channel?: string; receivers?: number };
    if (!message.panelId || message.panelId !== props.panelId) {
      return;
    }
    pubSubStatus.value = t('redisBrowser.publishedResult', { channel: message.channel ?? '', count: message.receivers ?? 0 });
    setTimeout(() => {
      pubSubStatus.value = '';
    }, 3000);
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
    selectKey(props.initialKey);
  }
});

onBeforeUnmount(() => {
  unsubscribeScan?.();
  unsubscribeDetail?.();
  unsubscribeError?.();
  unsubscribePubSubMessage?.();
  unsubscribePublishResult?.();
});

watch(
  () => store.detail,
  (next) => {
    if (!next) {
      editStringValue.value = '';
      editHashFields.value = [];
      return;
    }

    if (next.keyType === 'string' && typeof next.value === 'string') {
      editStringValue.value = next.value;
      return;
    }

    if (next.keyType === 'hash' && typeof next.value === 'object' && next.value !== null) {
      editHashFields.value = Object.entries(next.value as Record<string, string>).map(
        ([field, value]) => ({ field, value: String(value ?? '') })
      );
      return;
    }

    editStringValue.value = '';
    editHashFields.value = [];
  }
);
</script>

<template>
  <main class="redis-root dbx-surface">
    <!-- Top Mode Tab Bar -->
    <header class="redis-top-nav dbx-border">
      <div class="tab-group">
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'browser' }"
          @click="store.activeTab = 'browser'"
        >
          {{ t('Key Browser') }}
        </button>
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'pubsub' }"
          @click="store.activeTab = 'pubsub'"
        >
          {{ t('Pub/Sub Live Console') }}
          <span v-if="store.pubSubMessages.length" class="badge">{{ store.pubSubMessages.length }}</span>
        </button>
      </div>
      <div class="header-spacer"></div>
      <span v-if="store.error" class="header-error">{{ store.error }}</span>
    </header>

    <!-- Key Browser Mode -->
    <template v-if="store.activeTab === 'browser'">
      <header class="redis-header dbx-border">
        <form class="pattern-inline" @submit.prevent="onPatternSubmit">
          <label class="pattern-label" for="redis-pattern">{{ t('Filter') }}</label>
          <input
            id="redis-pattern"
            v-model="patternInput"
            type="text"
            class="pattern-input"
            :placeholder="t('redisBrowser.searchPlaceholder')"
          />
          <button type="submit" class="dbx-button">{{ t('redisBrowser.refresh') }}</button>
        </form>
      </header>

      <section class="redis-split">
        <aside class="keys-panel dbx-border">
          <div class="keys-list">
            <button
              v-for="key in store.keys"
              :key="key"
              class="key-item"
              :class="{ selected: store.selectedKey === key }"
              type="button"
              @click="selectKey(key)"
            >
              {{ key }}
            </button>
            <p v-if="store.keys.length === 0 && !store.loading" class="keys-empty">
              {{ t('redisBrowser.noKeysFound') }}
            </p>
          </div>
          <div class="keys-footer dbx-border">
            <button
              v-if="hasMoreKeys"
              class="dbx-button"
              type="button"
              :disabled="store.loading"
              @click="scanKeys(false)"
            >
              {{ store.loading ? t('Loading...') : t('Load more') }}
            </button>
          </div>
        </aside>

        <section class="detail-panel">
          <header v-if="store.detail" class="detail-toolbar dbx-border">
            <span class="detail-type-badge">{{ store.detail.keyType }}</span>
            <span class="detail-key-title">{{ store.detail.key }}</span>
            <span class="detail-ttl-label">{{ t('TTL') }}: {{ ttlDisplay }}</span>

            <form class="ttl-inline" @submit.prevent="applyTtl">
              <input
                v-model="editTtlSeconds"
                type="number"
                min="0"
                placeholder="TTL (s)"
                class="ttl-input"
              />
              <button type="submit" class="dbx-button">{{ t('Set') }}</button>
            </form>

            <button
              v-if="store.detail.keyType === 'stream'"
              class="dbx-button primary"
              type="button"
              @click="showXaddModal = true"
            >
              {{ t('Append Stream Entry (XADD)') }}
            </button>

            <button
              v-if="canEdit"
              class="dbx-button primary"
              type="button"
              @click="saveValue"
            >
              {{ t('redisBrowser.save') }}
            </button>

            <button class="dbx-button destructive" type="button" @click="deleteCurrentKey">
              {{ t('redisBrowser.deleteKey') }}
            </button>
          </header>

          <p v-if="showTruncatedWarning" class="truncated-warning">
            {{ t('Value truncated at 256KB threshold.') }}
          </p>

          <DbxDataGrid
            v-if="usesDataGrid && gridResult"
            class="redis-value-grid"
            :result="gridResult"
            :editable="gridEditable"
            context="results"
            @reload="reloadCurrentKey"
          />

          <textarea
            v-else-if="store.detail?.keyType === 'string'"
            v-model="editStringValue"
            class="value-textarea"
          ></textarea>

          <div v-else-if="!store.detail" class="detail-state">
            {{ t('Select a key to view value') }}
          </div>
        </section>
      </section>
    </template>

    <!-- Pub/Sub Console Mode -->
    <template v-else-if="store.activeTab === 'pubsub'">
      <div class="pubsub-container">
        <!-- Subscriptions Toolbar -->
        <header class="pubsub-toolbar dbx-border">
          <div class="sub-form">
            <input
              v-model="newSubscribeChannel"
              type="text"
              class="pattern-input"
              :placeholder="t('Channel (e.g. notifications)')"
              @keydown.enter.prevent="subscribeChannel"
            />
            <button class="dbx-button primary" type="button" @click="subscribeChannel">
              {{ t('Subscribe') }}
            </button>
          </div>
          <div class="sub-form">
            <input
              v-model="newSubscribePattern"
              type="text"
              class="pattern-input"
              :placeholder="t('Pattern (e.g. user.*)')"
              @keydown.enter.prevent="subscribePattern"
            />
            <button class="dbx-button" type="button" @click="subscribePattern">
              {{ t('PSubscribe') }}
            </button>
          </div>
          <div class="header-spacer"></div>
          <button class="dbx-button" type="button" @click="store.clearPubSubMessages">
            {{ t('Clear Messages') }}
          </button>
        </header>

        <!-- Active Subscriptions Tags -->
        <div class="sub-tags dbx-border">
          <span class="tags-label">{{ t('Active Subscriptions') }}:</span>
          <span v-for="c in store.subscribedChannels" :key="c" class="sub-tag">
            {{ c }}
            <button class="tag-close" @click="unsubscribeChannel(c)">&times;</button>
          </span>
          <span v-for="p in store.subscribedPatterns" :key="p" class="sub-tag pattern">
            {{ p }} {{ t('redisBrowser.patternTag') }}
            <button class="tag-close" @click="unsubscribePattern(p)">&times;</button>
          </span>
          <span v-if="!store.subscribedChannels.length && !store.subscribedPatterns.length" class="sub-empty">
            {{ t('No active subscriptions. Enter channel above to listen.') }}
          </span>
        </div>

        <!-- Live Message Feed -->
        <div class="pubsub-messages-table-wrap">
          <table class="pubsub-table">
            <thead>
              <tr>
                <th style="width: 110px;">{{ t('Time') }}</th>
                <th style="width: 160px;">{{ t('Channel') }}</th>
                <th style="width: 140px;">{{ t('Pattern') }}</th>
                <th>{{ t('Message Payload') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(msg, idx) in store.pubSubMessages" :key="idx">
                <td class="mono-cell text-muted">{{ formatPubSubTime(msg.timestamp) }}</td>
                <td class="mono-cell font-bold">{{ msg.channel }}</td>
                <td class="mono-cell text-muted">{{ msg.pattern || '-' }}</td>
                <td class="mono-cell payload-cell">{{ msg.message }}</td>
              </tr>
              <tr v-if="store.pubSubMessages.length === 0">
                <td colspan="4" class="empty-feed-cell">
                  {{ t('Listening for real-time messages...') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Publish Bar -->
        <footer class="pubsub-publish-bar dbx-border">
          <div class="pub-inputs">
            <input
              v-model="publishChannel"
              type="text"
              class="pattern-input channel-input"
              :placeholder="t('Publish to channel...')"
            />
            <input
              v-model="publishMessage"
              type="text"
              class="pattern-input message-input"
              :placeholder="t('Payload message...')"
              @keydown.enter.prevent="submitPublish"
            />
            <button class="dbx-button primary" type="button" @click="submitPublish">
              {{ t('Publish Message') }}
            </button>
            <span v-if="pubSubStatus" class="pub-status">{{ pubSubStatus }}</span>
          </div>
        </footer>
      </div>
    </template>

    <!-- XADD Stream Entry Dialog Modal -->
    <div v-if="showXaddModal" class="modal-overlay" @click.self="showXaddModal = false">
      <div class="modal-card dbx-surface dbx-border">
        <h3>{{ t('Append Stream Entry (XADD)') }}</h3>
        <p class="modal-subtitle">{{ t('Stream Key') }}: <code>{{ store.detail?.key }}</code></p>

        <div class="form-row">
          <label>{{ t('Entry ID (* for auto-generate)') }}</label>
          <input v-model="xaddEntryId" type="text" class="pattern-input" placeholder="*" />
        </div>

        <div class="form-row">
          <label>{{ t('Maxlen Trimming (Optional)') }}</label>
          <input v-model.number="xaddMaxlen" type="number" min="1" class="pattern-input" placeholder="e.g. 1000" />
        </div>

        <div class="fields-header">
          <span>{{ t('Fields (Key-Value Pairs)') }}</span>
          <button class="dbx-button" type="button" @click="addXaddField">+ {{ t('Add Field') }}</button>
        </div>

        <div class="fields-list">
          <div v-for="(f, i) in xaddFields" :key="i" class="field-row">
            <input v-model="f.field" type="text" class="pattern-input" :placeholder="t('Field name')" />
            <input v-model="f.value" type="text" class="pattern-input" :placeholder="t('Field value')" />
            <button class="dbx-button destructive" type="button" @click="removeXaddField(i)">&times;</button>
          </div>
        </div>

        <div class="modal-actions">
          <button class="dbx-button" type="button" @click="showXaddModal = false">{{ t('Cancel') }}</button>
          <button class="dbx-button primary" type="button" @click="submitXadd">{{ t('Execute XADD') }}</button>
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.redis-root {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
  box-sizing: border-box;
  overflow: hidden;
  background: var(--background);
  color: var(--foreground);
}

.redis-top-nav {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 38px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 90%, transparent);
}

.tab-group {
  display: flex;
  gap: 4px;
}

.nav-tab {
  background: transparent;
  border: none;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--muted-foreground);
  cursor: pointer;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.nav-tab:hover {
  background: var(--accent);
  color: var(--foreground);
}

.nav-tab.active {
  background: var(--accent);
  color: var(--foreground);
  font-weight: 600;
}

.badge {
  background: var(--primary);
  color: var(--primary-foreground);
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 999px;
}

.redis-header,
.pubsub-toolbar,
.detail-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 80%, transparent);
  flex-shrink: 0;
  font-size: 12px;
}

.header-spacer {
  flex: 1;
}

.pattern-inline,
.sub-form,
.ttl-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pattern-input {
  height: 24px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--secondary);
  color: var(--foreground);
  font-size: 12px;
  padding: 0 8px;
  font-family: var(--font-mono);
}

.ttl-input {
  width: 80px;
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

.detail-type-badge {
  background: var(--accent);
  color: var(--accent-foreground);
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: bold;
}

.detail-key-title {
  font-weight: 600;
  font-family: var(--font-mono);
}

.detail-ttl-label {
  color: var(--muted-foreground);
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
  background: var(--secondary);
  color: var(--foreground);
  padding: 12px;
  resize: none;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  outline: none;
}

/* Pub/Sub Layout */
.pubsub-container {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.sub-tags {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 95%, transparent);
  flex-wrap: wrap;
  font-size: 12px;
}

.tags-label {
  color: var(--muted-foreground);
}

.sub-tag {
  background: var(--accent);
  color: var(--accent-foreground);
  padding: 2px 8px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--font-mono);
}

.sub-tag.pattern {
  border: 1px dashed var(--border);
}

.tag-close {
  background: transparent;
  border: none;
  cursor: pointer;
  color: inherit;
  font-weight: bold;
}

.sub-empty {
  color: var(--muted-foreground);
  font-style: italic;
}

.pubsub-messages-table-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.pubsub-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.pubsub-table th,
.pubsub-table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  text-align: left;
}

.pubsub-table th {
  background: color-mix(in srgb, var(--background) 85%, transparent);
  position: sticky;
  top: 0;
  z-index: 1;
}

.mono-cell {
  font-family: var(--font-mono);
}

.text-muted {
  color: var(--muted-foreground);
}

.font-bold {
  font-weight: 600;
}

.payload-cell {
  white-space: pre-wrap;
  word-break: break-all;
}

.empty-feed-cell {
  text-align: center;
  padding: 40px;
  color: var(--muted-foreground);
}

.pubsub-publish-bar {
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 90%, transparent);
}

.pub-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
}

.channel-input {
  width: 180px;
}

.message-input {
  flex: 1;
}

.pub-status {
  font-size: 12px;
  color: #1f8a65;
  font-weight: 500;
}

/* Modal styles */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}

.modal-card {
  background: var(--background);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 20px;
  width: 480px;
  max-width: 90vw;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
}

.modal-card h3 {
  margin: 0 0 4px;
  font-size: 16px;
}

.modal-subtitle {
  margin: 0 0 16px;
  font-size: 12px;
  color: var(--muted-foreground);
}

.form-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
  font-size: 12px;
}

.fields-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: 12px 0 8px;
  font-size: 12px;
  font-weight: 600;
}

.fields-list {
  max-height: 180px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}

.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr 28px;
  gap: 8px;
  align-items: center;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
