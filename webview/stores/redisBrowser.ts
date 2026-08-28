import { defineStore } from 'pinia';
import { computed, markRaw, ref, shallowRef } from 'vue';
import { buildRedisKeyTree, type RedisKeyTreeNode } from '../utils/redisKeyTree';

export type RedisValueType = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream';

export interface RedisDatabaseItem {
  index: number;
  name: string;
  keysCount: number;
}

export interface RedisKeyDetailState {
  key: string;
  keyType: RedisValueType;
  value: unknown;
  ttl: number;
  /** True when a single value exceeded the 256KB byte cap (not "more elements exist"). */
  truncated: boolean;
  display?: 'text' | 'base64';
  byteLength?: number;
  /** Cursor for the next collection page; null when fully loaded. */
  nextCursor: string | null;
  /** Total collection size (HLEN/LLEN/SCARD/ZCARD/XLEN). */
  elementCount?: number;
}

export interface RedisScanResultMessage {
  panelId: string;
  keys: string[];
  cursor: string;
  database?: string;
}

export interface RedisKeyDetailMessage {
  panelId: string;
  key: string;
  keyType: RedisValueType;
  value: unknown;
  ttl: number;
  truncated: boolean;
  display?: 'text' | 'base64';
  byteLength?: number;
  nextCursor?: string | null;
  elementCount?: number;
  /** True when this payload is a continuation page that should merge into the current detail. */
  appended?: boolean;
}

/**
 * Merges a continuation page into the currently loaded detail. Pure function
 * so pagination merging is unit-testable without the store.
 */
export function mergeKeyDetailPage(
  prev: RedisKeyDetailState,
  page: RedisKeyDetailMessage
): RedisKeyDetailState {
  let value: unknown = page.value;

  if (prev.keyType === 'hash') {
    const prevRecord = (prev.value ?? {}) as Record<string, string>;
    const pageRecord = (page.value ?? {}) as Record<string, string>;
    value = { ...prevRecord, ...pageRecord };
  } else if (Array.isArray(prev.value) && Array.isArray(page.value)) {
    value = [...prev.value, ...page.value];
  }

  return {
    key: prev.key,
    keyType: prev.keyType,
    value,
    ttl: page.ttl,
    truncated: prev.truncated || page.truncated,
    display: prev.display,
    byteLength: prev.byteLength,
    nextCursor: page.nextCursor ?? null,
    elementCount: page.elementCount ?? prev.elementCount
  };
}

/**
 * Computes the hash save payload from the loaded snapshot vs. the edited
 * field rows: fields present in the snapshot but absent from the edit are
 * returned as `delFields` so the backend can HDEL them (RD-03).
 */
export function diffHashFields(
  original: Record<string, string>,
  edited: Array<{ field: string; value: string }>
): { value: Record<string, string>; delFields: string[] } {
  const value: Record<string, string> = {};
  for (const item of edited) {
    if (item.field.trim() !== '') {
      value[item.field] = item.value;
    }
  }
  const delFields = Object.keys(original ?? {}).filter((field) => !(field in value));
  return { value, delFields };
}

export interface RedisPubSubMessagePayload {
  channel: string;
  pattern?: string;
  message: string;
  timestamp: number;
}

export interface RedisPubSubMessageItem extends RedisPubSubMessagePayload {
  /** Stable auto-incrementing id used as a render key. */
  id: number;
}

export interface RedisErrorMessage {
  panelId: string;
  message: string;
}

export interface RedisSlowLogItem {
  id: number;
  timestamp: number;
  durationUs: number;
  command: string[];
  clientIp?: string;
  clientName?: string;
}

export interface RedisConnectedClientItem {
  id: string;
  addr: string;
  name: string;
  age: number;
  idle: number;
  flags: string;
  db: string;
  cmd: string;
}

export interface RedisCliEntry {
  id: string;
  command: string;
  result: string;
  durationMs?: number;
  isError?: boolean;
  /** True when a dangerous command's confirmation dialog was dismissed. */
  cancelled?: boolean;
  timestamp: number;
}

export const useRedisBrowserStore = defineStore('redisBrowser', () => {
  const panelId = ref('');
  const connectionId = ref('');
  const connectionLabel = ref('');
  const currentDb = ref('0');
  const databases = ref<RedisDatabaseItem[]>([]);
  const activeTab = ref<'browser' | 'pubsub' | 'slowlog' | 'cli'>('browser');
  const viewMode = ref<'tree' | 'flat'>('tree');
  const expandedFolders = ref<Set<string>>(new Set());
  const pattern = ref('*');
  // Key lists and value details can be large; track them by reference only.
  const keys = shallowRef<string[]>([]);
  const cursor = ref('0');
  const selectedKey = ref('');
  const detail = shallowRef<RedisKeyDetailState | null>(null);
  const loading = ref(false);
  const error = ref('');

  const keyTree = computed(() => buildRedisKeyTree(keys.value));

  // Pub/Sub state
  const MAX_PUBSUB_MESSAGES = 500;
  let pubSubMessageSeq = 0;
  const subscribedChannels = ref<string[]>([]);
  const subscribedPatterns = ref<string[]>([]);
  const pubSubMessages = ref<RedisPubSubMessageItem[]>([]);

  // Slow log state
  const slowLogs = ref<RedisSlowLogItem[]>([]);
  const clientList = ref<RedisConnectedClientItem[]>([]);
  const slowLogLoading = ref(false);

  // CLI state
  const cliOutputs = ref<RedisCliEntry[]>([]);
  const cliHistory = ref<string[]>([]);
  const cliLoading = ref(false);

  function initialize(options: {
    panelId: string;
    connectionId: string;
    connectionLabel: string;
    database?: string;
    pattern?: string;
  }): void {
    panelId.value = options.panelId;
    connectionId.value = options.connectionId;
    connectionLabel.value = options.connectionLabel;
    currentDb.value = options.database?.trim() || '0';
    pattern.value = options.pattern?.trim() || '*';
    keys.value = [];
    cursor.value = '0';
    selectedKey.value = '';
    detail.value = null;
    loading.value = false;
    error.value = '';
    expandedFolders.value = new Set();
    subscribedChannels.value = [];
    subscribedPatterns.value = [];
    pubSubMessages.value = [];
    slowLogs.value = [];
    clientList.value = [];
    slowLogLoading.value = false;
    cliOutputs.value = [];
    cliLoading.value = false;
  }

  function setDatabase(db: string): void {
    if (currentDb.value === db) return;
    currentDb.value = db;
    keys.value = [];
    cursor.value = '0';
    selectedKey.value = '';
    detail.value = null;
    expandedFolders.value = new Set();
  }

  function setDatabases(list: RedisDatabaseItem[]): void {
    databases.value = list;
  }

  function toggleFolder(folderPath: string): void {
    const next = new Set(expandedFolders.value);
    if (next.has(folderPath)) {
      next.delete(folderPath);
    } else {
      next.add(folderPath);
    }
    expandedFolders.value = next;
  }

  function expandFolder(folderPath: string): void {
    const next = new Set(expandedFolders.value);
    next.add(folderPath);
    expandedFolders.value = next;
  }

  function isFolderExpanded(folderPath: string): boolean {
    return expandedFolders.value.has(folderPath);
  }

  function setPattern(nextPattern: string): void {
    pattern.value = nextPattern;
  }

  function startScan(resetKeys: boolean): void {
    loading.value = true;
    error.value = '';
    if (resetKeys) {
      keys.value = [];
      cursor.value = '0';
    }
  }

  function applyScanResult(payload: RedisScanResultMessage): void {
    if (payload.panelId !== panelId.value) {
      return;
    }

    loading.value = false;
    error.value = '';
    keys.value = [...keys.value, ...payload.keys];
    cursor.value = payload.cursor;
  }

  function startKeyLoad(key: string): void {
    selectedKey.value = key;
    detail.value = null;
    loading.value = true;
    error.value = '';
  }

  function applyKeyDetail(payload: RedisKeyDetailMessage): void {
    if (payload.panelId !== panelId.value) {
      return;
    }

    loading.value = false;
    error.value = '';
    selectedKey.value = payload.key;

    const current = detail.value;
    if (
      payload.appended === true &&
      current !== null &&
      current.key === payload.key &&
      current.keyType === payload.keyType
    ) {
      // Continuation page: merge into the loaded detail instead of replacing.
      detail.value = markRaw(mergeKeyDetailPage(current, payload));
      return;
    }

    // Values can be huge (lists, streams, binary blobs); never proxy them.
    detail.value = markRaw({
      key: payload.key,
      keyType: payload.keyType,
      value: payload.value,
      ttl: payload.ttl,
      truncated: payload.truncated,
      display: payload.display,
      byteLength: payload.byteLength,
      nextCursor: payload.nextCursor ?? null,
      elementCount: payload.elementCount
    });

    // Newly created keys (redisCreateKey) and direct navigations may not be in
    // the scanned list yet; surface them at the top so they are selectable.
    if (!keys.value.includes(payload.key)) {
      keys.value = [payload.key, ...keys.value];
    }
  }

  function applyError(payload: RedisErrorMessage): void {
    if (payload.panelId !== panelId.value) {
      return;
    }

    loading.value = false;
    error.value = payload.message;
  }

  function removeKey(key: string): void {
    keys.value = keys.value.filter((entry) => entry !== key);
    if (selectedKey.value === key) {
      selectedKey.value = '';
      detail.value = null;
    }
  }

  function clearDetail(): void {
    selectedKey.value = '';
    detail.value = null;
  }

  function addPubSubMessage(msg: RedisPubSubMessagePayload): void {
    // Append (oldest first) so existing rows keep stable ids; views render reversed.
    pubSubMessageSeq += 1;
    pubSubMessages.value.push({ ...msg, id: pubSubMessageSeq });
    const overflow = pubSubMessages.value.length - MAX_PUBSUB_MESSAGES;
    if (overflow > 0) {
      pubSubMessages.value.splice(0, overflow);
    }
  }

  function clearPubSubMessages(): void {
    pubSubMessages.value = [];
  }

  function addSubscribedChannel(channel: string): void {
    if (!subscribedChannels.value.includes(channel)) {
      subscribedChannels.value.push(channel);
    }
  }

  function removeSubscribedChannel(channel: string): void {
    subscribedChannels.value = subscribedChannels.value.filter((c) => c !== channel);
  }

  function addSubscribedPattern(p: string): void {
    if (!subscribedPatterns.value.includes(p)) {
      subscribedPatterns.value.push(p);
    }
  }

  function removeSubscribedPattern(p: string): void {
    subscribedPatterns.value = subscribedPatterns.value.filter((entry) => entry !== p);
  }

  function setSlowLogsData(logs: RedisSlowLogItem[], clients: RedisConnectedClientItem[]): void {
    slowLogs.value = logs;
    clientList.value = clients;
    slowLogLoading.value = false;
  }

  function clearSlowLogs(): void {
    slowLogs.value = [];
  }

  function addCliOutput(entry: RedisCliEntry): void {
    cliOutputs.value.push(entry);
    if (!cliHistory.value.includes(entry.command)) {
      cliHistory.value.push(entry.command);
    }
    cliLoading.value = false;
  }

  function clearCliOutputs(): void {
    cliOutputs.value = [];
  }

  return {
    panelId,
    connectionId,
    connectionLabel,
    activeTab,
    pattern,
    keys,
    cursor,
    selectedKey,
    detail,
    loading,
    error,
    subscribedChannels,
    subscribedPatterns,
    pubSubMessages,
    slowLogs,
    clientList,
    slowLogLoading,
    cliOutputs,
    cliHistory,
    cliLoading,
    initialize,
    setPattern,
    currentDb,
    databases,
    viewMode,
    expandedFolders,
    keyTree,
    setDatabase,
    setDatabases,
    toggleFolder,
    expandFolder,
    isFolderExpanded,
    startScan,
    applyScanResult,
    startKeyLoad,
    applyKeyDetail,
    applyError,
    removeKey,
    clearDetail,
    addPubSubMessage,
    clearPubSubMessages,
    addSubscribedChannel,
    removeSubscribedChannel,
    addSubscribedPattern,
    removeSubscribedPattern,
    setSlowLogsData,
    clearSlowLogs,
    addCliOutput,
    clearCliOutputs
  };
});
