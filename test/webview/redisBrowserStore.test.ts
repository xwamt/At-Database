import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useRedisBrowserStore } from '../../webview/stores/redisBrowser';

describe('redisBrowser store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('initializes with connection metadata and default pattern', () => {
    const store = useRedisBrowserStore();

    store.initialize({
      panelId: 'panel-redis',
      connectionId: 'conn-1',
      connectionLabel: 'Local Redis'
    });

    expect(store.panelId).toBe('panel-redis');
    expect(store.connectionId).toBe('conn-1');
    expect(store.connectionLabel).toBe('Local Redis');
    expect(store.pattern).toBe('*');
    expect(store.keys).toEqual([]);
    expect(store.cursor).toBe('0');
  });

  it('appends scan results and tracks cursor', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'panel-scan', connectionId: 'c1', connectionLabel: 'Redis' });
    store.startScan(true);

    store.applyScanResult({
      panelId: 'panel-scan',
      keys: ['user:1', 'user:2'],
      cursor: '42'
    });

    expect(store.loading).toBe(false);
    expect(store.keys).toEqual(['user:1', 'user:2']);
    expect(store.cursor).toBe('42');
  });

  it('records key detail for active panel', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'panel-detail', connectionId: 'c1', connectionLabel: 'Redis' });
    store.startKeyLoad('session:abc');

    store.applyKeyDetail({
      panelId: 'panel-detail',
      key: 'session:abc',
      keyType: 'string',
      value: 'token',
      ttl: 3600,
      truncated: false
    });

    expect(store.selectedKey).toBe('session:abc');
    expect(store.detail?.keyType).toBe('string');
    expect(store.detail?.value).toBe('token');
  });

  it('records errors for active panel', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'panel-err', connectionId: 'c1', connectionLabel: 'Redis' });
    store.startScan(true);

    store.applyError({
      panelId: 'panel-err',
      message: 'Connection refused'
    });

    expect(store.loading).toBe(false);
    expect(store.error).toBe('Connection refused');
  });

  it('removes deleted keys from list and clears selection', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'panel-del', connectionId: 'c1', connectionLabel: 'Redis' });
    store.applyScanResult({ panelId: 'panel-del', keys: ['a', 'b'], cursor: '0' });
    store.applyKeyDetail({
      panelId: 'panel-del',
      key: 'a',
      keyType: 'string',
      value: '1',
      ttl: -1,
      truncated: false
    });

    store.removeKey('a');

    expect(store.keys).toEqual(['b']);
    expect(store.selectedKey).toBe('');
    expect(store.detail).toBeNull();
  });

  it('manages pubsub subscriptions and incoming messages', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'panel-pubsub', connectionId: 'c1', connectionLabel: 'Redis' });

    store.addSubscribedChannel('chat');
    store.addSubscribedPattern('order.*');

    expect(store.subscribedChannels).toEqual(['chat']);
    expect(store.subscribedPatterns).toEqual(['order.*']);

    store.addPubSubMessage({
      channel: 'chat',
      message: 'Hello World',
      timestamp: 1712345678000
    });

    expect(store.pubSubMessages).toHaveLength(1);
    expect(store.pubSubMessages[0].message).toBe('Hello World');

    store.removeSubscribedChannel('chat');
    expect(store.subscribedChannels).toEqual([]);

    store.clearPubSubMessages();
    expect(store.pubSubMessages).toEqual([]);
  });
});
