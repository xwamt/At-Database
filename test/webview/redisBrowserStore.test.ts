import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  diffHashFields,
  mergeKeyDetailPage,
  useRedisBrowserStore,
  type RedisKeyDetailState
} from '../../webview/stores/redisBrowser';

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

  it('appends pubsub messages oldest-first with stable incrementing ids', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-pubsub-ids', connectionId: 'c1', connectionLabel: 'Redis' });

    store.addPubSubMessage({ channel: 'a', message: 'first', timestamp: 1 });
    store.addPubSubMessage({ channel: 'a', message: 'second', timestamp: 2 });

    expect(store.pubSubMessages.map((m) => m.message)).toEqual(['first', 'second']);
    expect(store.pubSubMessages[0].id).toBeLessThan(store.pubSubMessages[1].id);
  });

  it('caps the pubsub buffer at 500, dropping the oldest messages', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-pubsub-cap', connectionId: 'c1', connectionLabel: 'Redis' });

    for (let i = 0; i < 505; i++) {
      store.addPubSubMessage({ channel: 'a', message: `msg-${i}`, timestamp: i });
    }

    expect(store.pubSubMessages).toHaveLength(500);
    expect(store.pubSubMessages[0].message).toBe('msg-5');
    expect(store.pubSubMessages.at(-1)?.message).toBe('msg-504');
  });

  it('keeps key detail values by reference without deep-proxying them', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-raw', connectionId: 'c1', connectionLabel: 'Redis' });

    const bigValue = Array.from({ length: 3 }, (_, i) => ({ member: `m${i}`, score: i }));
    store.applyKeyDetail({
      panelId: 'p-raw',
      key: 'zset:big',
      keyType: 'zset',
      value: bigValue,
      ttl: -1,
      truncated: false
    });

    // markRaw + shallowRef keep the payload identity intact (no reactive proxy).
    expect(store.detail?.value).toBe(bigValue);
  });

  it('switches database and computes keyTree', () => {
    const store = useRedisBrowserStore();
    store.initialize({
      panelId: 'panel-multi-db',
      connectionId: 'c1',
      connectionLabel: 'Redis',
      database: '0'
    });

    expect(store.currentDb).toBe('0');
    store.setDatabases([
      { index: 0, name: 'db0', keysCount: 307 },
      { index: 1, name: 'db1', keysCount: 0 }
    ]);
    expect(store.databases).toHaveLength(2);

    store.applyScanResult({
      panelId: 'panel-multi-db',
      keys: ['login_tokens:user:1', 'login_tokens:user:2', 'sys_dict:type'],
      cursor: '0'
    });

    expect(store.keyTree.length).toBe(2);
    expect(store.keyTree[0].name).toBe('login_tokens');
    expect(store.keyTree[0].keyCount).toBe(2);

    store.toggleFolder('login_tokens');
    expect(store.isFolderExpanded('login_tokens')).toBe(true);
    store.toggleFolder('login_tokens');
    expect(store.isFolderExpanded('login_tokens')).toBe(false);

    store.setDatabase('1');
    expect(store.currentDb).toBe('1');
    expect(store.keys).toEqual([]);
  });

  it('manages slow log state', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-slow', connectionId: 'c1', connectionLabel: 'Redis' });

    store.setSlowLogsData(
      [
        {
          id: 1,
          timestamp: 1710000000000,
          durationUs: 12000,
          command: ['KEYS', '*'],
          clientIp: '127.0.0.1:1234'
        }
      ],
      [
        {
          id: '1',
          addr: '127.0.0.1:1234',
          name: '',
          age: 10,
          idle: 0,
          flags: 'N',
          db: '0',
          cmd: 'keys'
        }
      ]
    );

    expect(store.slowLogs).toHaveLength(1);
    expect(store.clientList).toHaveLength(1);
    expect(store.slowLogs[0].command).toEqual(['KEYS', '*']);

    store.clearSlowLogs();
    expect(store.slowLogs).toEqual([]);
  });

  it('folds a second scan page into the same keyTree', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-tree-pages', connectionId: 'c1', connectionLabel: 'Redis' });

    store.applyScanResult({ panelId: 'p-tree-pages', keys: ['user:1', 'user:2'], cursor: '7' });
    store.applyScanResult({ panelId: 'p-tree-pages', keys: ['order:1'], cursor: '0' });

    expect(store.keys).toEqual(['user:1', 'user:2', 'order:1']);
    const names = store.keyTree.map((node) => node.name);
    expect(names).toContain('user');
    expect(names).toContain('order');
    expect(store.keyTree.find((node) => node.name === 'user')?.keyCount).toBe(2);
    expect(store.keyTree.find((node) => node.name === 'order')?.keyCount).toBe(1);
  });

  it('setDatabase resets keys, cursor, selection, detail and expanded folders', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-db-reset', connectionId: 'c1', connectionLabel: 'Redis', database: '0' });

    store.applyScanResult({ panelId: 'p-db-reset', keys: ['ns:a', 'ns:b'], cursor: '5' });
    store.applyKeyDetail({
      panelId: 'p-db-reset',
      key: 'ns:a',
      keyType: 'string',
      value: 'v',
      ttl: -1,
      truncated: false
    });
    store.toggleFolder('ns');

    store.setDatabase('3');

    expect(store.currentDb).toBe('3');
    expect(store.keys).toEqual([]);
    expect(store.cursor).toBe('0');
    expect(store.selectedKey).toBe('');
    expect(store.detail).toBeNull();
    expect(store.expandedFolders.size).toBe(0);
  });

  it('stores nextCursor and elementCount from key detail payloads', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-page', connectionId: 'c1', connectionLabel: 'Redis' });

    store.applyKeyDetail({
      panelId: 'p-page',
      key: 'big-list',
      keyType: 'list',
      value: ['a', 'b'],
      ttl: -1,
      truncated: false,
      nextCursor: '200',
      elementCount: 1000
    });

    expect(store.detail?.nextCursor).toBe('200');
    expect(store.detail?.elementCount).toBe(1000);
  });

  it('merges appended pages into the loaded detail instead of replacing it', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-append', connectionId: 'c1', connectionLabel: 'Redis' });

    store.applyKeyDetail({
      panelId: 'p-append',
      key: 'big-list',
      keyType: 'list',
      value: ['a', 'b'],
      ttl: -1,
      truncated: false,
      nextCursor: '2',
      elementCount: 4
    });
    store.applyKeyDetail({
      panelId: 'p-append',
      key: 'big-list',
      keyType: 'list',
      value: ['c', 'd'],
      ttl: -1,
      truncated: false,
      nextCursor: null,
      elementCount: 4,
      appended: true
    });

    expect(store.detail?.value).toEqual(['a', 'b', 'c', 'd']);
    expect(store.detail?.nextCursor).toBeNull();
  });

  it('appended=false payloads replace the detail entirely', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-replace', connectionId: 'c1', connectionLabel: 'Redis' });

    store.applyKeyDetail({
      panelId: 'p-replace',
      key: 'big-list',
      keyType: 'list',
      value: ['a', 'b'],
      ttl: -1,
      truncated: false,
      nextCursor: '2',
      elementCount: 4
    });
    store.applyKeyDetail({
      panelId: 'p-replace',
      key: 'big-list',
      keyType: 'list',
      value: ['x'],
      ttl: -1,
      truncated: false,
      nextCursor: null,
      elementCount: 1,
      appended: false
    });

    expect(store.detail?.value).toEqual(['x']);
    expect(store.detail?.elementCount).toBe(1);
  });

  it('unshifts and selects keys that are not in the scanned list yet', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-new-key', connectionId: 'c1', connectionLabel: 'Redis' });
    store.applyScanResult({ panelId: 'p-new-key', keys: ['existing'], cursor: '0' });

    store.applyKeyDetail({
      panelId: 'p-new-key',
      key: 'brand-new',
      keyType: 'string',
      value: 'v',
      ttl: -1,
      truncated: false
    });

    expect(store.keys).toEqual(['brand-new', 'existing']);
    expect(store.selectedKey).toBe('brand-new');

    // Re-selecting an already listed key must not duplicate it.
    store.applyKeyDetail({
      panelId: 'p-new-key',
      key: 'existing',
      keyType: 'string',
      value: 'v2',
      ttl: -1,
      truncated: false
    });
    expect(store.keys).toEqual(['brand-new', 'existing']);
  });

  it('records cancelled CLI entries without polluting history dedupe', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-cli-cancel', connectionId: 'c1', connectionLabel: 'Redis' });

    store.addCliOutput({
      id: 'cmd-1',
      command: 'FLUSHALL',
      result: '(cancelled)',
      durationMs: 0,
      isError: false,
      cancelled: true,
      timestamp: Date.now()
    });
    store.addCliOutput({
      id: 'cmd-2',
      command: 'FLUSHALL',
      result: '(cancelled)',
      durationMs: 0,
      isError: false,
      cancelled: true,
      timestamp: Date.now()
    });

    expect(store.cliOutputs).toHaveLength(2);
    expect(store.cliOutputs[0].cancelled).toBe(true);
    expect(store.cliHistory).toEqual(['FLUSHALL']);
  });

  it('manages cli console output and command history', () => {
    const store = useRedisBrowserStore();
    store.initialize({ panelId: 'p-cli', connectionId: 'c1', connectionLabel: 'Redis' });

    store.addCliOutput({
      id: 'cmd-1',
      command: 'PING',
      result: 'PONG',
      durationMs: 1,
      isError: false,
      timestamp: Date.now()
    });

    expect(store.cliOutputs).toHaveLength(1);
    expect(store.cliHistory).toEqual(['PING']);

    store.addCliOutput({
      id: 'cmd-2',
      command: 'PING',
      result: 'PONG',
      durationMs: 1,
      isError: false,
      timestamp: Date.now()
    });

    // History should deduplicate identical commands
    expect(store.cliOutputs).toHaveLength(2);
    expect(store.cliHistory).toEqual(['PING']);

    store.clearCliOutputs();
    expect(store.cliOutputs).toEqual([]);
    expect(store.cliHistory).toEqual(['PING']);
  });
});

describe('mergeKeyDetailPage', () => {
  function baseDetail(overrides: Partial<RedisKeyDetailState>): RedisKeyDetailState {
    return {
      key: 'k',
      keyType: 'list',
      value: [],
      ttl: -1,
      truncated: false,
      nextCursor: null,
      ...overrides
    };
  }

  it('merges hash pages field-by-field', () => {
    const merged = mergeKeyDetailPage(
      baseDetail({ keyType: 'hash', value: { a: '1', b: '2' }, nextCursor: '9', elementCount: 4 }),
      {
        panelId: 'p',
        key: 'k',
        keyType: 'hash',
        value: { b: '2b', c: '3' },
        ttl: -1,
        truncated: false,
        nextCursor: null,
        elementCount: 4,
        appended: true
      }
    );

    expect(merged.value).toEqual({ a: '1', b: '2b', c: '3' });
    expect(merged.nextCursor).toBeNull();
    expect(merged.elementCount).toBe(4);
  });

  it('concatenates list/set/zset/stream pages', () => {
    const merged = mergeKeyDetailPage(
      baseDetail({ value: ['a'], nextCursor: '1', elementCount: 3 }),
      {
        panelId: 'p',
        key: 'k',
        keyType: 'list',
        value: ['b', 'c'],
        ttl: -1,
        truncated: false,
        nextCursor: null,
        appended: true
      }
    );

    expect(merged.value).toEqual(['a', 'b', 'c']);
    expect(merged.elementCount).toBe(3);
  });

  it('keeps the 256KB truncation flag sticky across pages', () => {
    const merged = mergeKeyDetailPage(
      baseDetail({ value: ['a'], truncated: true, nextCursor: '1' }),
      {
        panelId: 'p',
        key: 'k',
        keyType: 'list',
        value: ['b'],
        ttl: -1,
        truncated: false,
        nextCursor: null,
        appended: true
      }
    );

    expect(merged.truncated).toBe(true);
  });
});

describe('diffHashFields', () => {
  it('reports removed snapshot fields as delFields and keeps edited values', () => {
    const { value, delFields } = diffHashFields({ a: '1', b: '2', c: '3' }, [
      { field: 'a', value: '1' },
      { field: 'c', value: '3-updated' }
    ]);

    expect(value).toEqual({ a: '1', c: '3-updated' });
    expect(delFields).toEqual(['b']);
  });

  it('ignores blank field names and handles empty snapshots', () => {
    const { value, delFields } = diffHashFields({}, [
      { field: '  ', value: 'x' },
      { field: 'n', value: 'v' }
    ]);

    expect(value).toEqual({ n: 'v' });
    expect(delFields).toEqual([]);
  });

  it('deleting every row produces delFields for the whole snapshot', () => {
    const { value, delFields } = diffHashFields({ a: '1', b: '2' }, []);

    expect(value).toEqual({});
    expect(delFields).toEqual(['a', 'b']);
  });
});

