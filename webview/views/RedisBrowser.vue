<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import DbxDataGrid, { type DbxGridResult } from '../components/dbx/DbxDataGrid.vue';
import RedisKeyTreeNodeItem from '../components/redis/RedisKeyTreeNodeItem.vue';
import {
  diffHashFields,
  useRedisBrowserStore,
  type RedisValueType,
  type RedisPubSubMessagePayload,
  type RedisSlowLogItem,
  type RedisConnectedClientItem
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
  initialDatabase?: string;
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

// Element mutation modal state (list/set/zset/stream writes)
type MutateOp = 'push' | 'lset' | 'lremIndex' | 'sadd' | 'srem' | 'zadd' | 'zrem' | 'xdel';
const showMutateModal = ref(false);
const mutateOp = ref<MutateOp>('push');
const mutateText = ref('');
const mutateIndex = ref('');
const mutateMember = ref('');
const mutateScore = ref('0');
const listPushHead = ref(false);

// Create-key modal state
const showCreateModal = ref(false);
const createKeyName = ref('');
const createKeyType = ref<RedisValueType>('string');
const createStringValue = ref('');
const createFields = ref<Array<{ field: string; value: string }>>([{ field: '', value: '' }]);
const createElementsText = ref('');
const createZsetEntries = ref<Array<{ member: string; score: string }>>([{ member: '', score: '0' }]);
const createTtl = ref('');
const REDIS_KEY_TYPES: RedisValueType[] = ['string', 'hash', 'list', 'set', 'zset', 'stream'];

// Pub/Sub state
const newSubscribeChannel = ref('');
const newSubscribePattern = ref('');
const publishChannel = ref('');
const publishMessage = ref('');
const pubSubStatus = ref('');

// Slow Log state
const slowLogCount = ref(100);

// CLI state
const cliInput = ref('');
const historyIndex = ref(-1);
const cliOutputContainer = ref<HTMLElement | null>(null);

let unsubscribeScan: (() => void) | null = null;
let unsubscribeDetail: (() => void) | null = null;
let unsubscribeKeyDeleted: (() => void) | null = null;
let unsubscribeDatabases: (() => void) | null = null;
let unsubscribeNavigate: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;
let unsubscribePubSubMessage: (() => void) | null = null;
let unsubscribePubSubBatch: (() => void) | null = null;
let unsubscribePublishResult: (() => void) | null = null;
let unsubscribeSlowLogs: (() => void) | null = null;
let unsubscribeCliResult: (() => void) | null = null;

// Store keeps messages oldest-first (stable ids); the feed shows newest first.
const pubSubMessagesNewestFirst = computed(() => [...store.pubSubMessages].reverse());

function fetchSlowLogs(count?: number): void {
  store.slowLogLoading = true;
  props.vscode.postMessage({
    type: 'redisGetSlowLogs',
    panelId: props.panelId,
    connectionId: props.connectionId,
    count: count ?? slowLogCount.value,
    database: store.currentDb
  });
}

function resetSlowLogs(): void {
  store.slowLogLoading = true;
  props.vscode.postMessage({
    type: 'redisResetSlowLogs',
    panelId: props.panelId,
    connectionId: props.connectionId,
    database: store.currentDb
  });
}

function formatDurationUs(us: number): string {
  if (us < 1000) {
    return `${us} µs`;
  }
  return `${(us / 1000).toFixed(2)} ms`;
}

function formatSlowLogTimestamp(ts: number): string {
  return new Date(ts).toLocaleTimeString();
}

function executeCli(rawCmd?: string): void {
  const cmd = (rawCmd ?? cliInput.value).trim();
  if (!cmd) return;

  store.cliLoading = true;
  props.vscode.postMessage({
    type: 'redisExecuteCli',
    panelId: props.panelId,
    connectionId: props.connectionId,
    command: cmd,
    database: store.currentDb
  });

  cliInput.value = '';
  historyIndex.value = -1;

  setTimeout(() => {
    if (cliOutputContainer.value) {
      cliOutputContainer.value.scrollTop = cliOutputContainer.value.scrollHeight;
    }
  }, 100);
}

function onCliKeyDown(e: KeyboardEvent): void {
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (store.cliHistory.length === 0) return;
    if (historyIndex.value === -1) {
      historyIndex.value = store.cliHistory.length - 1;
    } else if (historyIndex.value > 0) {
      historyIndex.value--;
    }
    cliInput.value = store.cliHistory[historyIndex.value] ?? '';
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (historyIndex.value === -1) return;
    if (historyIndex.value < store.cliHistory.length - 1) {
      historyIndex.value++;
      cliInput.value = store.cliHistory[historyIndex.value] ?? '';
    } else {
      historyIndex.value = -1;
      cliInput.value = '';
    }
  }
}

const hasMoreKeys = computed(() => store.cursor !== '0');
const canEdit = computed(
  () =>
    store.detail?.display !== 'base64' &&
    (store.detail?.keyType === 'string' || store.detail?.keyType === 'hash')
);
// `truncated` strictly means "a single value exceeded the 256KB cap"; unloaded
// collection pages are reported separately through nextCursor/elementCount.
const showTruncatedWarning = computed(() => Boolean(store.detail?.truncated));
const isCollectionDetail = computed(
  () => store.detail !== null && store.detail.keyType !== 'string'
);
const hasMoreElements = computed(
  () => isCollectionDetail.value && store.detail?.nextCursor != null
);
const loadedElementsCount = computed(() => {
  const detail = store.detail;
  if (!detail) {
    return 0;
  }
  if (detail.keyType === 'hash') {
    return typeof detail.value === 'object' && detail.value !== null
      ? Object.keys(detail.value as Record<string, string>).length
      : 0;
  }
  return Array.isArray(detail.value) ? detail.value.length : 0;
});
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
    database: store.currentDb,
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
    database: store.currentDb,
    key
  });
}

function reloadCurrentKey(): void {
  if (store.selectedKey) {
    selectKey(store.selectedKey);
  }
}

function loadMoreElements(): void {
  const detail = store.detail;
  if (!detail || detail.nextCursor == null) {
    return;
  }
  store.loading = true;
  props.vscode.postMessage({
    type: 'redisGet',
    panelId: props.panelId,
    connectionId: props.connectionId,
    database: store.currentDb,
    key: detail.key,
    cursor: detail.nextCursor
  });
}

function persistKey(): void {
  const detail = store.detail;
  if (!detail) {
    return;
  }
  props.vscode.postMessage({
    type: 'redisPersist',
    panelId: props.panelId,
    connectionId: props.connectionId,
    database: store.currentDb,
    key: detail.key
  });
}

function onDatabaseChange(event: Event): void {
  const select = event.target as HTMLSelectElement;
  store.setDatabase(select.value);
  props.bridge.setState({ database: store.currentDb, pattern: store.pattern });
  scanKeys(true);
}

function saveValue(): void {
  const detail = store.detail;
  if (!detail || !canEdit.value) {
    return;
  }

  if (detail.keyType === 'hash') {
    // Diff against the loaded snapshot so removed rows are HDELed (RD-03).
    const snapshot =
      typeof detail.value === 'object' && detail.value !== null
        ? (detail.value as Record<string, string>)
        : {};
    const { value, delFields } = diffHashFields(snapshot, editHashFields.value);
    props.vscode.postMessage({
      type: 'redisSet',
      panelId: props.panelId,
      connectionId: props.connectionId,
      database: store.currentDb,
      key: detail.key,
      keyType: detail.keyType,
      value,
      delFields
    });
    return;
  }

  props.vscode.postMessage({
    type: 'redisSet',
    panelId: props.panelId,
    connectionId: props.connectionId,
    database: store.currentDb,
    key: detail.key,
    keyType: detail.keyType,
    value: editStringValue.value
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
    database: store.currentDb,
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

  // No optimistic removal: the extension shows the confirm dialog and answers
  // with redisKeyDeleted only after the DEL actually ran, so cancelling keeps
  // the key in the list.
  props.vscode.postMessage({
    type: 'redisDelete',
    panelId: props.panelId,
    connectionId: props.connectionId,
    database: store.currentDb,
    key: detail.key
  });
}

function onPatternSubmit(): void {
  store.setPattern(patternInput.value.trim() || '*');
  props.bridge.setState({ database: store.currentDb, pattern: store.pattern });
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
    database: store.currentDb,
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

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

const mutateModalTitle = computed(() => {
  switch (mutateOp.value) {
    case 'push':
      return t('redisBrowser.addElements');
    case 'lset':
      return t('redisBrowser.editListElement');
    case 'lremIndex':
      return t('redisBrowser.removeListElement');
    case 'sadd':
      return t('redisBrowser.addMembers');
    case 'srem':
    case 'zrem':
      return t('redisBrowser.removeMembers');
    case 'zadd':
      return t('redisBrowser.addZsetMember');
    case 'xdel':
      return t('redisBrowser.deleteStreamEntries');
    default:
      return '';
  }
});

function openMutateModal(op: MutateOp): void {
  mutateOp.value = op;
  mutateText.value = '';
  mutateIndex.value = '';
  mutateMember.value = '';
  mutateScore.value = '0';
  listPushHead.value = false;
  showMutateModal.value = true;
}

function submitMutate(): void {
  const detail = store.detail;
  if (!detail) {
    return;
  }

  const base = {
    type: 'redisMutate',
    panelId: props.panelId,
    connectionId: props.connectionId,
    database: store.currentDb,
    key: detail.key
  };

  let payload: Record<string, unknown> | null = null;
  switch (mutateOp.value) {
    case 'push': {
      const values = splitLines(mutateText.value);
      if (values.length > 0) {
        payload = { op: listPushHead.value ? 'lpush' : 'rpush', values };
      }
      break;
    }
    case 'lset': {
      const index = Number(mutateIndex.value);
      if (Number.isInteger(index)) {
        payload = { op: 'lset', index, value: mutateText.value };
      }
      break;
    }
    case 'lremIndex': {
      const index = Number(mutateIndex.value);
      if (Number.isInteger(index)) {
        payload = { op: 'lremIndex', index };
      }
      break;
    }
    case 'sadd':
    case 'srem':
    case 'zrem': {
      const members = splitLines(mutateText.value);
      if (members.length > 0) {
        payload = { op: mutateOp.value, members };
      }
      break;
    }
    case 'zadd': {
      const member = mutateMember.value;
      const score = Number(mutateScore.value);
      if (member !== '' && Number.isFinite(score)) {
        payload = { op: 'zadd', entries: [{ member, score }] };
      }
      break;
    }
    case 'xdel': {
      const entryIds = splitLines(mutateText.value);
      if (entryIds.length > 0) {
        payload = { op: 'xdel', entryIds };
      }
      break;
    }
  }

  if (!payload) {
    return;
  }
  props.vscode.postMessage({ ...base, ...payload });
  showMutateModal.value = false;
}

function openCreateModal(): void {
  createKeyName.value = '';
  createKeyType.value = 'string';
  createStringValue.value = '';
  createFields.value = [{ field: '', value: '' }];
  createElementsText.value = '';
  createZsetEntries.value = [{ member: '', score: '0' }];
  createTtl.value = '';
  showCreateModal.value = true;
}

function submitCreateKey(): void {
  const key = createKeyName.value.trim();
  if (!key) {
    return;
  }
  const keyType = createKeyType.value;

  let value: unknown;
  if (keyType === 'string') {
    value = createStringValue.value;
  } else if (keyType === 'hash' || keyType === 'stream') {
    const record: Record<string, string> = {};
    for (const item of createFields.value) {
      if (item.field.trim() !== '') {
        record[item.field.trim()] = item.value;
      }
    }
    if (Object.keys(record).length === 0) {
      return;
    }
    value = record;
  } else if (keyType === 'list' || keyType === 'set') {
    const elements = splitLines(createElementsText.value);
    if (elements.length === 0) {
      return;
    }
    value = elements;
  } else {
    const entries = createZsetEntries.value
      .filter((entry) => entry.member.trim() !== '')
      .map((entry) => ({ member: entry.member, score: Number(entry.score) || 0 }));
    if (entries.length === 0) {
      return;
    }
    value = entries;
  }

  const ttl = Number(createTtl.value);
  props.vscode.postMessage({
    type: 'redisCreateKey',
    panelId: props.panelId,
    connectionId: props.connectionId,
    database: store.currentDb,
    key,
    keyType,
    value,
    ttl: Number.isFinite(ttl) && ttl > 0 ? ttl : undefined
  });
  showCreateModal.value = false;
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
  const persisted = props.bridge.getState<{ pattern?: string; database?: string }>();
  const initialDatabase =
    persisted?.database ||
    props.initialDatabase ||
    document.body.getAttribute('data-initial-database') ||
    '0';

  store.initialize({
    panelId: props.panelId,
    connectionId: props.connectionId,
    connectionLabel: props.connectionLabel,
    database: initialDatabase,
    pattern: persisted?.pattern ?? '*'
  });
  patternInput.value = store.pattern;

  // Initialize PubSub listener
  props.vscode.postMessage({
    type: 'redisPubSubInit',
    panelId: props.panelId,
    connectionId: props.connectionId
  });

  // Request all databases list
  props.vscode.postMessage({
    type: 'redisGetDatabases',
    panelId: props.panelId,
    connectionId: props.connectionId
  });

  unsubscribeDatabases = props.bridge.on('redisDatabasesResult', (payload) => {
    const message = payload as {
      panelId?: string;
      databases?: Array<{ index: number; name: string; keysCount: number }>;
    };
    if (!message.panelId || message.panelId !== props.panelId || !message.databases) {
      return;
    }
    store.setDatabases(message.databases);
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
      nextCursor?: string | null;
      elementCount?: number;
      appended?: boolean;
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
      byteLength: message.byteLength,
      nextCursor: message.nextCursor ?? null,
      elementCount: message.elementCount,
      appended: Boolean(message.appended)
    });
  });

  unsubscribeKeyDeleted = props.bridge.on('redisKeyDeleted', (payload) => {
    const message = payload as { panelId?: string; key?: string };
    if (!message.panelId || message.panelId !== props.panelId || !message.key) {
      return;
    }
    store.removeKey(message.key);
  });

  unsubscribePubSubMessage = props.bridge.on('redisPubSubMessage', (payload) => {
    const message = payload as { panelId?: string; payload?: RedisPubSubMessagePayload };
    if (!message.panelId || message.panelId !== props.panelId || !message.payload) {
      return;
    }
    store.addPubSubMessage(message.payload);
  });

  // Batched variant: the extension may coalesce bursts into one message.
  unsubscribePubSubBatch = props.bridge.on('redisPubSubBatch', (payload) => {
    const message = payload as { panelId?: string; payloads?: RedisPubSubMessagePayload[] };
    if (!message.panelId || message.panelId !== props.panelId || !Array.isArray(message.payloads)) {
      return;
    }
    for (const item of message.payloads) {
      store.addPubSubMessage(item);
    }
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

  unsubscribeNavigate = props.bridge.on('redisNavigate', (payload) => {
    const message = payload as { panelId?: string; database?: string; key?: string };
    if (message.database !== undefined && message.database !== store.currentDb) {
      store.setDatabase(message.database);
      scanKeys(true);
    }
    if (message.key) {
      selectKey(message.key);
    }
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

  unsubscribeSlowLogs = props.bridge.on('redisSlowLogsResult', (payload) => {
    const message = payload as {
      panelId?: string;
      slowLogs?: RedisSlowLogItem[];
      clientList?: RedisConnectedClientItem[];
    };
    if (!message.panelId || message.panelId !== props.panelId) {
      return;
    }
    store.setSlowLogsData(message.slowLogs ?? [], message.clientList ?? []);
  });

  unsubscribeCliResult = props.bridge.on('redisCliResult', (payload) => {
    const message = payload as {
      panelId?: string;
      command?: string;
      result?: string;
      durationMs?: number;
      isError?: boolean;
      cancelled?: boolean;
    };
    if (!message.panelId || message.panelId !== props.panelId || !message.command) {
      return;
    }
    store.addCliOutput({
      id: String(Date.now() + Math.random()),
      command: message.command,
      result: message.result ?? '',
      durationMs: message.durationMs,
      isError: Boolean(message.isError),
      cancelled: Boolean(message.cancelled),
      timestamp: Date.now()
    });
    setTimeout(() => {
      if (cliOutputContainer.value) {
        cliOutputContainer.value.scrollTop = cliOutputContainer.value.scrollHeight;
      }
    }, 50);
  });

  scanKeys(true);

  if (props.initialKey) {
    selectKey(props.initialKey);
  }
});

onBeforeUnmount(() => {
  unsubscribeScan?.();
  unsubscribeDetail?.();
  unsubscribeKeyDeleted?.();
  unsubscribeDatabases?.();
  unsubscribeNavigate?.();
  unsubscribeError?.();
  unsubscribePubSubMessage?.();
  unsubscribePubSubBatch?.();
  unsubscribePublishResult?.();
  unsubscribeSlowLogs?.();
  unsubscribeCliResult?.();
});

watch(
  () => store.activeTab,
  (tab) => {
    if (tab === 'slowlog' && store.slowLogs.length === 0) {
      fetchSlowLogs();
    }
  }
);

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
    <header class="redis-top-nav dbx-border">      <div class="tab-group">
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'browser' }"
          @click="store.activeTab = 'browser'"
        >
          {{ t('redisBrowser.keyBrowser') }}
        </button>
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'pubsub' }"
          @click="store.activeTab = 'pubsub'"
        >
          {{ t('redisBrowser.pubSubConsole') }}
          <span v-if="store.pubSubMessages.length" class="badge">{{ store.pubSubMessages.length }}</span>
        </button>
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'slowlog' }"
          @click="store.activeTab = 'slowlog'"
        >
          {{ t('redisBrowser.slowLog') }}
          <span v-if="store.slowLogs.length" class="badge">{{ store.slowLogs.length }}</span>
        </button>
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'cli' }"
          @click="store.activeTab = 'cli'"
        >
          {{ t('redisBrowser.cli') }}
        </button>
      </div>
      <div class="header-spacer"></div>
      <span v-if="store.error" class="header-error">{{ store.error }}</span>
    </header>

    <!-- Key Browser Mode -->
    <template v-if="store.activeTab === 'browser'">
      <header class="redis-header dbx-border">
        <div class="db-switcher">
          <span class="db-label">DB</span>
          <select class="db-select" :value="store.currentDb" @change="onDatabaseChange">
            <template v-if="store.databases.length > 0">
              <option v-for="db in store.databases" :key="db.index" :value="String(db.index)">
                {{ db.name }} ({{ db.keysCount }})
              </option>
            </template>
            <option v-else :value="store.currentDb">db{{ store.currentDb }}</option>
          </select>
        </div>

        <form class="pattern-inline" @submit.prevent="onPatternSubmit">
          <input
            v-model="patternInput"
            type="text"
            class="pattern-input"
            :placeholder="t('redisBrowser.searchPlaceholder')"
          />
          <button type="submit" class="dbx-button">{{ t('redisBrowser.refresh') }}</button>
        </form>

        <button class="dbx-button primary" type="button" @click="openCreateModal">
          + {{ t('redisBrowser.newKey') }}
        </button>

        <div class="view-mode-toggle">
          <button
            class="view-mode-btn"
            :class="{ active: store.viewMode === 'tree' }"
            type="button"
            @click="store.viewMode = 'tree'"
          >
            {{ t('redisBrowser.treeView') }}
          </button>
          <button
            class="view-mode-btn"
            :class="{ active: store.viewMode === 'flat' }"
            type="button"
            @click="store.viewMode = 'flat'"
          >
            {{ t('redisBrowser.flatView') }}
          </button>
        </div>
      </header>

      <section class="redis-split">
        <aside class="keys-panel dbx-border">
          <div class="keys-list">
            <template v-if="store.viewMode === 'tree'">
              <RedisKeyTreeNodeItem
                v-for="node in store.keyTree"
                :key="node.id"
                :node="node"
                :selected-key="store.selectedKey"
                :expanded-folders="store.expandedFolders"
                @select-key="selectKey"
                @toggle-folder="store.toggleFolder"
              />
            </template>
            <template v-else>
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
            </template>
            <p v-if="store.keys.length === 0 && !store.loading" class="keys-empty">
              {{ t('redisBrowser.noKeysFound') }}
            </p>
          </div>
          <div v-if="hasMoreKeys" class="keys-footer dbx-border">
            <button class="dbx-button" type="button" :disabled="store.loading" @click="scanKeys(false)">
              {{ store.loading ? t('redisBrowser.loading') : t('redisBrowser.loadMore') }}
            </button>
          </div>
        </aside>

        <section class="detail-panel">
          <header v-if="store.detail" class="detail-toolbar dbx-border">
            <span class="detail-type-badge">{{ store.detail.keyType }}</span>
            <span class="detail-key-title">{{ store.detail.key }}</span>
            <span class="detail-ttl-label">{{ t('redisBrowser.ttlLabel') }}: {{ ttlDisplay }}</span>

            <form class="ttl-inline" @submit.prevent="applyTtl">
              <input
                v-model="editTtlSeconds"
                type="number"
                min="0"
                placeholder="TTL (s)"
                class="ttl-input"
              />
              <button type="submit" class="dbx-button">{{ t('redisBrowser.set') }}</button>
            </form>

            <button
              v-if="store.detail.ttl > 0"
              class="dbx-button"
              type="button"
              @click="persistKey"
            >
              {{ t('redisBrowser.persist') }}
            </button>

            <template v-if="store.detail.keyType === 'list'">
              <button class="dbx-button primary" type="button" @click="openMutateModal('push')">
                {{ t('redisBrowser.addElements') }}
              </button>
              <button class="dbx-button" type="button" @click="openMutateModal('lset')">
                {{ t('redisBrowser.editListElement') }}
              </button>
              <button class="dbx-button destructive" type="button" @click="openMutateModal('lremIndex')">
                {{ t('redisBrowser.removeListElement') }}
              </button>
            </template>

            <template v-else-if="store.detail.keyType === 'set'">
              <button class="dbx-button primary" type="button" @click="openMutateModal('sadd')">
                {{ t('redisBrowser.addMembers') }}
              </button>
              <button class="dbx-button destructive" type="button" @click="openMutateModal('srem')">
                {{ t('redisBrowser.removeMembers') }}
              </button>
            </template>

            <template v-else-if="store.detail.keyType === 'zset'">
              <button class="dbx-button primary" type="button" @click="openMutateModal('zadd')">
                {{ t('redisBrowser.addZsetMember') }}
              </button>
              <button class="dbx-button destructive" type="button" @click="openMutateModal('zrem')">
                {{ t('redisBrowser.removeMembers') }}
              </button>
            </template>

            <template v-else-if="store.detail.keyType === 'stream'">
              <button class="dbx-button primary" type="button" @click="showXaddModal = true">
                {{ t('redisBrowser.appendStream') }}
              </button>
              <button class="dbx-button destructive" type="button" @click="openMutateModal('xdel')">
                {{ t('redisBrowser.deleteStreamEntries') }}
              </button>
            </template>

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
            {{ t('redisBrowser.valueTruncated') }}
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

          <div v-else-if="!store.detail" class="detail-empty-placeholder">
            <div class="empty-icon">🔑</div>
            <p class="empty-text">{{ t('redisBrowser.selectKey') }}</p>
          </div>

          <footer
            v-if="isCollectionDetail && store.detail?.elementCount !== undefined"
            class="elements-bar dbx-border"
          >
            <span>
              {{ t('redisBrowser.loadedElements', { loaded: loadedElementsCount, total: store.detail.elementCount }) }}
            </span>
            <button
              v-if="hasMoreElements"
              class="dbx-button"
              type="button"
              :disabled="store.loading"
              @click="loadMoreElements"
            >
              {{ store.loading ? t('redisBrowser.loading') : t('redisBrowser.loadMoreElements') }}
            </button>
            <span v-if="hasMoreElements" class="elements-hint">
              {{ t('redisBrowser.moreElements') }}
            </span>
          </footer>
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
              :placeholder="t('redisBrowser.channelPlaceholder')"
              @keydown.enter.prevent="subscribeChannel"
            />
            <button class="dbx-button primary" type="button" @click="subscribeChannel">
              {{ t('redisBrowser.subscribe') }}
            </button>
          </div>
          <div class="sub-form">
            <input
              v-model="newSubscribePattern"
              type="text"
              class="pattern-input"
              :placeholder="t('redisBrowser.patternPlaceholder')"
              @keydown.enter.prevent="subscribePattern"
            />
            <button class="dbx-button" type="button" @click="subscribePattern">
              {{ t('redisBrowser.psubscribe') }}
            </button>
          </div>
          <div class="header-spacer"></div>
          <button
            class="dbx-button"
            type="button"
            :disabled="store.pubSubMessages.length === 0"
            @click="store.clearPubSubMessages()"
          >
            {{ t('redisBrowser.clearMessages') }}
          </button>
        </header>

        <!-- Active Subscriptions Tags -->
        <div class="sub-tags">
          <span class="sub-tags-label">{{ t('redisBrowser.activeSubscriptions') }}:</span>
          <span v-for="c in store.subscribedChannels" :key="c" class="sub-tag channel">
            {{ c }}
            <button class="tag-close" @click="unsubscribeChannel(c)">&times;</button>
          </span>
          <span v-for="p in store.subscribedPatterns" :key="p" class="sub-tag pattern">
            {{ p }} {{ t('redisBrowser.patternTag') }}
            <button class="tag-close" @click="unsubscribePattern(p)">&times;</button>
          </span>
          <span v-if="!store.subscribedChannels.length && !store.subscribedPatterns.length" class="sub-empty">
            {{ t('redisBrowser.noActiveSubscriptions') }}
          </span>
        </div>

        <!-- Live Message Feed -->
        <div class="pubsub-messages-table-wrap">
          <table class="pubsub-table">
            <thead>
              <tr>
                <th style="width: 110px;">{{ t('redisBrowser.time') }}</th>
                <th style="width: 160px;">{{ t('redisBrowser.channel') }}</th>
                <th style="width: 140px;">{{ t('redisBrowser.pattern') }}</th>
                <th>{{ t('redisBrowser.messagePayload') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="msg in pubSubMessagesNewestFirst" :key="msg.id">
                <td class="mono-cell text-muted">{{ formatPubSubTime(msg.timestamp) }}</td>
                <td class="mono-cell font-bold">{{ msg.channel }}</td>
                <td class="mono-cell text-muted">{{ msg.pattern || '-' }}</td>
                <td class="mono-cell payload-cell">{{ msg.message }}</td>
              </tr>
              <tr v-if="store.pubSubMessages.length === 0">
                <td colspan="4" class="empty-feed-cell">
                  {{ t('redisBrowser.listeningMessages') }}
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
              :placeholder="t('redisBrowser.publishChannel')"
            />
            <input
              v-model="publishMessage"
              type="text"
              class="pattern-input message-input"
              :placeholder="t('redisBrowser.publishPayload')"
              @keydown.enter.prevent="submitPublish"
            />
            <button class="dbx-button primary" type="button" @click="submitPublish">
              {{ t('redisBrowser.publishMessage') }}
            </button>
            <span v-if="pubSubStatus" class="pub-status">{{ pubSubStatus }}</span>
          </div>
        </footer>
      </div>
    </template>

    <!-- Slow Log Mode -->
    <template v-else-if="store.activeTab === 'slowlog'">
      <div class="slowlog-container">
        <header class="slowlog-toolbar dbx-border">
          <button
            class="dbx-button primary"
            type="button"
            :disabled="store.slowLogLoading"
            @click="fetchSlowLogs()"
          >
            {{ store.slowLogLoading ? t('redisBrowser.loadingSlowLogs') : t('redisBrowser.refresh') }}
          </button>

          <button
            class="dbx-button destructive"
            type="button"
            :disabled="store.slowLogLoading || store.slowLogs.length === 0"
            @click="resetSlowLogs"
          >
            {{ t('redisBrowser.resetSlowLog') }}
          </button>

          <div class="header-spacer"></div>

          <div class="count-selector">
            <label>{{ t('redisBrowser.maxEntries') }}:</label>
            <select v-model="slowLogCount" class="dbx-input select-count" @change="fetchSlowLogs(slowLogCount)">
              <option :value="25">25</option>
              <option :value="50">50</option>
              <option :value="100">100</option>
              <option :value="500">500</option>
            </select>
          </div>
        </header>

        <div class="slowlog-content">
          <div class="slowlog-table-wrap">
            <table class="slowlog-table">
              <thead>
                <tr>
                  <th style="width: 80px;"># ID</th>
                  <th style="width: 130px;">{{ t('redisBrowser.time') }}</th>
                  <th style="width: 120px;">{{ t('redisBrowser.executionTime') }}</th>
                  <th>{{ t('redisBrowser.command') }}</th>
                  <th style="width: 180px;">{{ t('redisBrowser.client') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="log in store.slowLogs" :key="log.id">
                  <td class="mono-cell text-muted">{{ log.id }}</td>
                  <td class="mono-cell">{{ formatSlowLogTimestamp(log.timestamp) }}</td>
                  <td>
                    <span
                      class="duration-badge"
                      :class="{
                        warning: log.durationUs >= 10000 && log.durationUs < 50000,
                        danger: log.durationUs >= 50000
                      }"
                    >
                      {{ formatDurationUs(log.durationUs) }}
                    </span>
                  </td>
                  <td class="mono-cell cmd-cell">
                    <code>{{ log.command.join(' ') }}</code>
                  </td>
                  <td class="mono-cell text-muted">
                    {{ log.clientIp || '-' }}
                    <span v-if="log.clientName" class="client-name">({{ log.clientName }})</span>
                  </td>
                </tr>
                <tr v-if="store.slowLogs.length === 0">
                  <td colspan="5" class="empty-feed-cell">
                    {{ store.slowLogLoading ? t('redisBrowser.loadingSlowLogs') : t('redisBrowser.noSlowLogs') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Connected Clients Section -->
          <div v-if="store.clientList.length > 0" class="clients-section dbx-border">
            <div class="clients-header">
              <span class="clients-title">{{ t('redisBrowser.connectedClients') }} ({{ store.clientList.length }})</span>
            </div>
            <div class="clients-table-wrap">
              <table class="clients-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>{{ t('redisBrowser.clientAddr') }}</th>
                    <th>DB</th>
                    <th>{{ t('redisBrowser.clientCmd') }}</th>
                    <th>{{ t('redisBrowser.ageSec') }}</th>
                    <th>{{ t('redisBrowser.idleSec') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="client in store.clientList" :key="client.id">
                    <td class="mono-cell">{{ client.id }}</td>
                    <td class="mono-cell font-bold">{{ client.addr }}</td>
                    <td class="mono-cell">db{{ client.db }}</td>
                    <td class="mono-cell cmd-cell"><code>{{ client.cmd }}</code></td>
                    <td class="mono-cell">{{ client.age }}</td>
                    <td class="mono-cell">{{ client.idle }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- Command Line Mode -->
    <template v-else-if="store.activeTab === 'cli'">
      <div class="cli-container">
        <!-- Quick command pills & clear bar -->
        <header class="cli-toolbar dbx-border">
          <span class="cli-label">{{ t('redisBrowser.quickCommands') }}:</span>
          <div class="quick-pills">
            <button
              v-for="cmd in ['PING', 'INFO', 'DBSIZE', 'CLIENT LIST', 'SLOWLOG GET 10', 'CONFIG GET *']"
              :key="cmd"
              class="quick-pill"
              type="button"
              @click="executeCli(cmd)"
            >
              {{ cmd }}
            </button>
          </div>
          <div class="header-spacer"></div>
          <button
            class="dbx-button"
            type="button"
            :disabled="store.cliOutputs.length === 0"
            @click="store.clearCliOutputs()"
          >
            {{ t('redisBrowser.clearOutput') }}
          </button>
        </header>

        <!-- Terminal Output Area -->
        <div ref="cliOutputContainer" class="cli-output-wrap">
          <div v-if="store.cliOutputs.length === 0" class="cli-welcome">
            <p class="welcome-title">Redis CLI Console</p>
            <p class="welcome-desc">{{ t('redisBrowser.cliWelcome') }}</p>
            <p class="welcome-hint">{{ t('redisBrowser.cliHint') }}</p>
          </div>

          <div v-for="item in store.cliOutputs" :key="item.id" class="cli-entry">
            <div class="cli-prompt-line">
              <span class="cli-timestamp">[{{ formatPubSubTime(item.timestamp) }}]</span>
              <span class="cli-prompt-host">{{ props.connectionLabel || 'redis' }}[db{{ store.currentDb }}]&gt;</span>
              <span class="cli-command-text">{{ item.command }}</span>
              <span v-if="item.durationMs !== undefined" class="cli-duration">({{ item.durationMs }}ms)</span>
            </div>
            <pre class="cli-result-block" :class="{ error: item.isError, cancelled: item.cancelled }">{{ item.result }}</pre>
          </div>
        </div>

        <!-- Terminal Input Bar -->
        <footer class="cli-input-bar dbx-border">
          <div class="cli-input-wrapper">
            <span class="cli-input-prefix">{{ props.connectionLabel || 'redis' }}[db{{ store.currentDb }}]&gt;</span>
            <input
              v-model="cliInput"
              type="text"
              class="cli-terminal-input"
              :placeholder="t('redisBrowser.cliPlaceholder')"
              :disabled="store.cliLoading"
              autofocus
              @keydown="onCliKeyDown"
              @keydown.enter.prevent="executeCli()"
            />
            <button
              class="dbx-button primary cli-send-btn"
              type="button"
              :disabled="store.cliLoading || !cliInput.trim()"
              @click="executeCli()"
            >
              {{ store.cliLoading ? t('redisBrowser.running') : t('redisBrowser.run') }}
            </button>
          </div>
        </footer>
      </div>
    </template>

    <!-- XADD Stream Entry Dialog Modal -->
    <div v-if="showXaddModal" class="modal-overlay" @click.self="showXaddModal = false">
      <div class="modal-card dbx-surface dbx-border">
        <h3>{{ t('redisBrowser.appendStream') }}</h3>
        <p class="modal-subtitle">{{ t('redisBrowser.streamKey') }}: <code>{{ store.detail?.key }}</code></p>

        <div class="form-row">
          <label>{{ t('redisBrowser.entryId') }}</label>
          <input v-model="xaddEntryId" type="text" class="pattern-input" placeholder="*" />
        </div>

        <div class="form-row">
          <label>{{ t('redisBrowser.maxlen') }}</label>
          <input v-model.number="xaddMaxlen" type="number" min="1" class="pattern-input" placeholder="e.g. 1000" />
        </div>

        <div class="fields-header">
          <span>{{ t('redisBrowser.fields') }}</span>
          <button class="dbx-button" type="button" @click="addXaddField">+ {{ t('redisBrowser.addField') }}</button>
        </div>

        <div class="fields-list">
          <div v-for="(f, i) in xaddFields" :key="i" class="field-row">
            <input v-model="f.field" type="text" class="pattern-input" :placeholder="t('redisBrowser.fieldName')" />
            <input v-model="f.value" type="text" class="pattern-input" :placeholder="t('redisBrowser.fieldValue')" />
            <button class="dbx-button destructive" type="button" @click="removeXaddField(i)">&times;</button>
          </div>
        </div>

        <div class="modal-actions">
          <button class="dbx-button" type="button" @click="showXaddModal = false">{{ t('redisBrowser.cancel') }}</button>
          <button class="dbx-button primary" type="button" @click="submitXadd">{{ t('redisBrowser.executeXadd') }}</button>
        </div>
      </div>
    </div>

    <!-- Element Mutation Modal (list/set/zset/stream writes) -->
    <div v-if="showMutateModal" class="modal-overlay" @click.self="showMutateModal = false">
      <div class="modal-card dbx-surface dbx-border">
        <h3>{{ mutateModalTitle }}</h3>
        <p class="modal-subtitle">{{ t('redisBrowser.keyName') }}: <code>{{ store.detail?.key }}</code></p>

        <template v-if="mutateOp === 'push'">
          <div class="form-row">
            <label>{{ t('redisBrowser.elementsOnePerLine') }}</label>
            <textarea v-model="mutateText" class="modal-textarea" rows="4"></textarea>
          </div>
          <label class="checkbox-row">
            <input v-model="listPushHead" type="checkbox" />
            {{ t('redisBrowser.insertAtHead') }}
          </label>
        </template>

        <template v-else-if="mutateOp === 'lset'">
          <div class="form-row">
            <label>{{ t('redisBrowser.listIndex') }}</label>
            <input v-model="mutateIndex" type="number" class="pattern-input" />
          </div>
          <div class="form-row">
            <label>{{ t('redisBrowser.value') }}</label>
            <textarea v-model="mutateText" class="modal-textarea" rows="3"></textarea>
          </div>
        </template>

        <div v-else-if="mutateOp === 'lremIndex'" class="form-row">
          <label>{{ t('redisBrowser.listIndex') }}</label>
          <input v-model="mutateIndex" type="number" class="pattern-input" />
        </div>

        <div v-else-if="mutateOp === 'sadd' || mutateOp === 'srem' || mutateOp === 'zrem'" class="form-row">
          <label>{{ t('redisBrowser.membersOnePerLine') }}</label>
          <textarea v-model="mutateText" class="modal-textarea" rows="4"></textarea>
        </div>

        <template v-else-if="mutateOp === 'zadd'">
          <div class="form-row">
            <label>{{ t('redisBrowser.member') }}</label>
            <input v-model="mutateMember" type="text" class="pattern-input" />
          </div>
          <div class="form-row">
            <label>{{ t('redisBrowser.score') }}</label>
            <input v-model="mutateScore" type="number" step="any" class="pattern-input" />
          </div>
        </template>

        <div v-else-if="mutateOp === 'xdel'" class="form-row">
          <label>{{ t('redisBrowser.entryIdsOnePerLine') }}</label>
          <textarea v-model="mutateText" class="modal-textarea" rows="4"></textarea>
        </div>

        <div class="modal-actions">
          <button class="dbx-button" type="button" @click="showMutateModal = false">{{ t('redisBrowser.cancel') }}</button>
          <button class="dbx-button primary" type="button" @click="submitMutate">{{ t('redisBrowser.apply') }}</button>
        </div>
      </div>
    </div>

    <!-- Create Key Modal -->
    <div v-if="showCreateModal" class="modal-overlay" @click.self="showCreateModal = false">
      <div class="modal-card dbx-surface dbx-border">
        <h3>{{ t('redisBrowser.newKey') }}</h3>

        <div class="form-row">
          <label>{{ t('redisBrowser.keyName') }}</label>
          <input v-model="createKeyName" type="text" class="pattern-input" />
        </div>

        <div class="form-row">
          <label>{{ t('redisBrowser.keyType') }}</label>
          <select v-model="createKeyType" class="db-select">
            <option v-for="typeOption in REDIS_KEY_TYPES" :key="typeOption" :value="typeOption">
              {{ typeOption }}
            </option>
          </select>
        </div>

        <div v-if="createKeyType === 'string'" class="form-row">
          <label>{{ t('redisBrowser.initialValue') }}</label>
          <textarea v-model="createStringValue" class="modal-textarea" rows="3"></textarea>
        </div>

        <template v-else-if="createKeyType === 'hash' || createKeyType === 'stream'">
          <div class="fields-header">
            <span>{{ t('redisBrowser.fields') }}</span>
            <button class="dbx-button" type="button" @click="createFields.push({ field: '', value: '' })">
              + {{ t('redisBrowser.addField') }}
            </button>
          </div>
          <div class="fields-list">
            <div v-for="(f, i) in createFields" :key="i" class="field-row">
              <input v-model="f.field" type="text" class="pattern-input" :placeholder="t('redisBrowser.fieldName')" />
              <input v-model="f.value" type="text" class="pattern-input" :placeholder="t('redisBrowser.fieldValue')" />
              <button class="dbx-button destructive" type="button" @click="createFields.splice(i, 1)">&times;</button>
            </div>
          </div>
        </template>

        <div v-else-if="createKeyType === 'list' || createKeyType === 'set'" class="form-row">
          <label>{{ t('redisBrowser.elementsOnePerLine') }}</label>
          <textarea v-model="createElementsText" class="modal-textarea" rows="4"></textarea>
        </div>

        <template v-else>
          <div class="fields-header">
            <span>{{ t('redisBrowser.zsetMembers') }}</span>
            <button class="dbx-button" type="button" @click="createZsetEntries.push({ member: '', score: '0' })">
              + {{ t('redisBrowser.addZsetMember') }}
            </button>
          </div>
          <div class="fields-list">
            <div v-for="(entry, i) in createZsetEntries" :key="i" class="field-row">
              <input v-model="entry.member" type="text" class="pattern-input" :placeholder="t('redisBrowser.member')" />
              <input v-model="entry.score" type="number" step="any" class="pattern-input" :placeholder="t('redisBrowser.score')" />
              <button class="dbx-button destructive" type="button" @click="createZsetEntries.splice(i, 1)">&times;</button>
            </div>
          </div>
        </template>

        <div class="form-row">
          <label>{{ t('redisBrowser.ttlOptional') }}</label>
          <input v-model="createTtl" type="number" min="1" class="pattern-input" />
        </div>

        <div class="modal-actions">
          <button class="dbx-button" type="button" @click="showCreateModal = false">{{ t('redisBrowser.cancel') }}</button>
          <button class="dbx-button primary" type="button" @click="submitCreateKey">{{ t('redisBrowser.createKey') }}</button>
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.redis-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  max-width: 100%;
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
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 90%, transparent);
  flex-shrink: 0;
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

.db-switcher {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.db-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted-foreground);
}

.db-select {
  height: 24px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--secondary);
  color: var(--foreground);
  font-size: 12px;
  padding: 0 6px;
  cursor: pointer;
}

.view-mode-toggle {
  display: inline-flex;
  gap: 2px;
  margin-left: auto;
}

.view-mode-btn {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 13px;
  cursor: pointer;
  opacity: 0.6;
  transition: all 0.15s ease;
}

.view-mode-btn:hover {
  opacity: 1;
  background: var(--secondary);
}

.view-mode-btn.active {
  opacity: 1;
  background: var(--secondary);
  border-color: var(--border);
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
  flex: 1;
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

.detail-empty-placeholder {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--muted-foreground);
  font-size: 13px;
}

.empty-icon {
  font-size: 36px;
  opacity: 0.7;
}

.empty-text {
  margin: 0;
  font-size: 13px;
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

.detail-toolbar {
  flex-wrap: wrap;
}

.elements-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 90%, transparent);
  font-size: 12px;
  color: var(--muted-foreground);
  flex-shrink: 0;
}

.elements-hint {
  font-size: 11px;
  opacity: 0.8;
}

.modal-textarea {
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--secondary);
  color: var(--foreground);
  font-size: 12px;
  padding: 6px 8px;
  font-family: var(--font-mono);
  resize: vertical;
}

.checkbox-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 12px;
  cursor: pointer;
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

/* Slow Log Layout */
.slowlog-container {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.slowlog-toolbar,
.cli-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 12px;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 85%, transparent);
  flex-shrink: 0;
  font-size: 12px;
}

.count-selector {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted-foreground);
}

.select-count {
  height: 24px;
  padding: 0 4px;
}

.slowlog-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.slowlog-table-wrap {
  flex: 1;
  min-height: 200px;
  overflow: auto;
}

.slowlog-table,
.clients-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.slowlog-table th,
.slowlog-table td,
.clients-table th,
.clients-table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  text-align: left;
}

.slowlog-table th,
.clients-table th {
  background: color-mix(in srgb, var(--background) 85%, transparent);
  position: sticky;
  top: 0;
  z-index: 1;
}

.duration-badge {
  display: inline-block;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-family: var(--font-mono);
  background: color-mix(in srgb, var(--accent) 70%, transparent);
  color: var(--foreground);
}

.duration-badge.warning {
  background: color-mix(in srgb, #cca700 20%, transparent);
  color: #cca700;
  font-weight: 600;
}

.duration-badge.danger {
  background: color-mix(in srgb, var(--destructive) 20%, transparent);
  color: var(--destructive);
  font-weight: 600;
}

.cmd-cell code {
  font-family: var(--font-mono);
  font-size: 12px;
  word-break: break-all;
  white-space: pre-wrap;
}

.client-name {
  color: var(--muted-foreground);
  margin-left: 4px;
}

.clients-section {
  border-top: 2px solid var(--border);
  background: var(--background);
}

.clients-header {
  padding: 8px 12px;
  font-weight: 600;
  font-size: 12px;
  background: color-mix(in srgb, var(--background) 90%, transparent);
}

.clients-table-wrap {
  max-height: 220px;
  overflow: auto;
}

/* CLI Terminal Layout */
.cli-container {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: var(--background);
}

.cli-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted-foreground);
}

.quick-pills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.quick-pill {
  background: var(--secondary);
  color: var(--foreground);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 2px 10px;
  font-size: 11px;
  font-family: var(--font-mono);
  cursor: pointer;
  transition: all 0.15s ease;
}

.quick-pill:hover {
  background: var(--accent);
  border-color: var(--accent);
}

.cli-output-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 16px;
  font-family: var(--font-mono);
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cli-welcome {
  padding: 24px;
  text-align: center;
  color: var(--muted-foreground);
}

.welcome-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--foreground);
  margin: 0 0 6px;
}

.welcome-desc {
  margin: 0 0 4px;
  font-size: 13px;
}

.welcome-hint {
  margin: 0;
  font-size: 12px;
  opacity: 0.8;
}

.cli-entry {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cli-prompt-line {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted-foreground);
  font-size: 12px;
}

.cli-prompt-host {
  color: var(--primary, #007acc);
  font-weight: 600;
}

.cli-command-text {
  color: var(--foreground);
  font-weight: 600;
  font-size: 13px;
}

.cli-duration {
  font-size: 11px;
  opacity: 0.7;
}

.cli-result-block {
  margin: 0;
  padding: 8px 12px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--secondary) 60%, transparent);
  color: var(--foreground);
  font-family: var(--font-mono);
  font-size: 12.5px;
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.45;
}

.cli-result-block.error {
  color: var(--destructive);
  background: color-mix(in srgb, var(--destructive) 10%, transparent);
}

.cli-result-block.cancelled {
  color: var(--muted-foreground);
  opacity: 0.75;
}

.cli-input-bar {
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 90%, transparent);
}

.cli-input-wrapper {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--secondary);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 2px 8px;
}

.cli-input-prefix {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--primary, #007acc);
  user-select: none;
}

.cli-terminal-input {
  flex: 1;
  height: 28px;
  border: none;
  background: transparent;
  color: var(--foreground);
  font-family: var(--font-mono);
  font-size: 13px;
  outline: none;
}

.cli-send-btn {
  height: 26px;
  padding: 0 12px;
}
</style>
