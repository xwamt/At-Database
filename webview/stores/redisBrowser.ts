import { defineStore } from 'pinia';
import { ref } from 'vue';

export type RedisValueType = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream';

export interface RedisKeyDetailState {
  key: string;
  keyType: RedisValueType;
  value: unknown;
  ttl: number;
  truncated: boolean;
  display?: 'text' | 'base64';
  byteLength?: number;
}

export interface RedisScanResultMessage {
  panelId: string;
  keys: string[];
  cursor: string;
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
}

export interface RedisErrorMessage {
  panelId: string;
  message: string;
}

export const useRedisBrowserStore = defineStore('redisBrowser', () => {
  const panelId = ref('');
  const connectionId = ref('');
  const connectionLabel = ref('');
  const pattern = ref('*');
  const keys = ref<string[]>([]);
  const cursor = ref('0');
  const selectedKey = ref('');
  const detail = ref<RedisKeyDetailState | null>(null);
  const loading = ref(false);
  const error = ref('');

  function initialize(options: {
    panelId: string;
    connectionId: string;
    connectionLabel: string;
    pattern?: string;
  }): void {
    panelId.value = options.panelId;
    connectionId.value = options.connectionId;
    connectionLabel.value = options.connectionLabel;
    pattern.value = options.pattern?.trim() || '*';
    keys.value = [];
    cursor.value = '0';
    selectedKey.value = '';
    detail.value = null;
    loading.value = false;
    error.value = '';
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
    detail.value = {
      key: payload.key,
      keyType: payload.keyType,
      value: payload.value,
      ttl: payload.ttl,
      truncated: payload.truncated,
      display: payload.display,
      byteLength: payload.byteLength
    };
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

  return {
    panelId,
    connectionId,
    connectionLabel,
    pattern,
    keys,
    cursor,
    selectedKey,
    detail,
    loading,
    error,
    initialize,
    setPattern,
    startScan,
    applyScanResult,
    startKeyLoad,
    applyKeyDetail,
    applyError,
    removeKey,
    clearDetail
  };
});
