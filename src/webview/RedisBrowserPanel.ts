import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import { parseCommandTokens, type RedisClient } from '../db/RedisClient';
import { classifyCliCommand } from '../db/redisCliGuard';
import { RedisPubSubManager } from '../db/RedisPubSubManager';
import type { RedisKeyDetail, RedisPubSubMessage, RedisValueType } from '../db/redisTypes';
import { getAllWebviewStrings, t } from '../i18n/t';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';
import { registerRedisPanel, unregisterRedisPanel } from './redisPanelRegistry';
import { themeBodyClass } from './theme';

interface RedisMessage {
  type?: string;
  panelId?: unknown;
  connectionId?: unknown;
  pattern?: unknown;
  cursor?: unknown;
  key?: unknown;
  value?: unknown;
  keyType?: unknown;
  seconds?: unknown;
  fields?: unknown;
  entryId?: unknown;
  trim?: unknown;
  channel?: unknown;
  message?: unknown;
  count?: unknown;
  command?: unknown;
  delFields?: unknown;
  op?: unknown;
  values?: unknown;
  index?: unknown;
  members?: unknown;
  entries?: unknown;
  entryIds?: unknown;
  head?: unknown;
  ttl?: unknown;
}

const pubSubManager = new RedisPubSubManager();
const activePanels = new Map<string, { panel: vscode.WebviewPanel; panelId: string }>();

/** Micro-batch window for forwarding pub/sub messages to the webview. */
const REDIS_PUBSUB_FLUSH_INTERVAL_MS = 80;

export class RedisBrowserPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    connectionService: ConnectionService,
    redisClient: RedisClient,
    initialKey?: string,
    initialDatabase?: string
  ): void {
    const currentDb = initialDatabase ?? connection.database ?? '0';
    const panelKey = `${connection.id}:${currentDb}`;
    const existing = activePanels.get(panelKey);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      if (initialKey !== undefined) {
        existing.panel.webview.postMessage({
          type: 'redisNavigate',
          panelId: existing.panelId,
          database: currentDb,
          key: initialKey
        });
      }
      return;
    }

    const panelId = randomUUID();
    try {
      registerRedisPanel(panelId, connection);
    } catch (error) {
      if (error instanceof Error && error.message === 'MAX_PANELS') {
        void vscode.window.showWarningMessage(
          t('AT Database supports up to 16 Redis browser panels. Close an existing tab and try again.')
        );
        return;
      }
      throw error;
    }

    const panel = vscode.window.createWebviewPanel(
      'dbRedisBrowser',
      t('Redis: {label} [{db}]', { label: connection.label, db: `db${currentDb}` }),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    activePanels.set(panelKey, { panel, panelId });

    registerPanel(panel);
    const themeClass = themeBodyClass();
    const initialKeyAttr = initialKey ? ` data-initial-key="${escapeAttr(initialKey)}"` : '';
    const initialDbAttr = ` data-initial-database="${escapeAttr(currentDb)}"`;

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'redis-browser.js'),
        styles: webviewStyles(context, 'redis-browser')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-connection-id="${escapeAttr(connection.id)}" data-connection-label="${escapeAttr(connection.label)}"${initialKeyAttr}${initialDbAttr}`,
        strings: getAllWebviewStrings()
      }
    );

    const postError = (message: string): void => {
      panel.webview.postMessage({ type: 'redisError', panelId, message });
    };

    // Single serialization point for redisKeyDetail responses. `appended`
    // marks continuation pages (RD-02); write-refreshes always send the first
    // page with appended=false.
    const postKeyDetail = (detail: RedisKeyDetail, appended: boolean): void => {
      panel.webview.postMessage({
        type: 'redisKeyDetail',
        panelId,
        key: detail.key,
        keyType: detail.type,
        value: detail.value,
        ttl: detail.ttl,
        truncated: detail.truncated,
        display: detail.display,
        byteLength: detail.byteLength,
        elementCount: detail.elementCount,
        nextCursor: detail.nextCursor ?? null,
        appended
      });
    };

    // Pub/sub messages are micro-batched so a busy channel produces at most
    // one postMessage per flush window instead of one per message.
    let pubSubBuffer: RedisPubSubMessage[] = [];
    let pubSubFlushTimer: ReturnType<typeof setTimeout> | undefined;

    const flushPubSubMessages = (): void => {
      pubSubFlushTimer = undefined;
      if (pubSubBuffer.length === 0) {
        return;
      }
      const payloads = pubSubBuffer;
      pubSubBuffer = [];
      if (payloads.length === 1) {
        // Keep the legacy single-message event for backward compatibility.
        panel.webview.postMessage({
          type: 'redisPubSubMessage',
          panelId,
          payload: payloads[0]
        });
        return;
      }
      panel.webview.postMessage({
        type: 'redisPubSubBatch',
        panelId,
        payloads
      });
    };

    const enqueuePubSubMessage = (msg: RedisPubSubMessage): void => {
      pubSubBuffer.push(msg);
      if (pubSubFlushTimer === undefined) {
        pubSubFlushTimer = setTimeout(flushPubSubMessages, REDIS_PUBSUB_FLUSH_INTERVAL_MS);
      }
    };

    panel.webview.onDidReceiveMessage(async (message: RedisMessage & { database?: unknown }) => {
      if (message.panelId !== undefined && message.panelId !== panelId) {
        return;
      }

      const connectionId = String(message.connectionId ?? '');
      if (connectionId !== connection.id) {
        return;
      }

      const dbOverride = message.database !== undefined ? String(message.database) : undefined;
      const dbOptions = dbOverride !== undefined ? { database: dbOverride } : undefined;

      try {
        if (message.type === 'redisGetDatabases') {
          const databases = await connectionService.withRedis(connectionId, (options) =>
            redisClient.listDatabases(options)
          );
          panel.webview.postMessage({
            type: 'redisDatabasesResult',
            panelId,
            databases
          });
          return;
        }

        if (message.type === 'redisScan') {
          const pattern = String(message.pattern ?? '*');
          const cursor = String(message.cursor ?? '0');
          const result = await connectionService.withRedis(
            connectionId,
            (options) => redisClient.scanKeys(options, pattern, cursor),
            dbOptions
          );
          panel.webview.postMessage({
            type: 'redisScanResult',
            panelId,
            keys: result.keys,
            cursor: result.cursor,
            database: dbOverride
          });
          return;
        }

        // First-page read used by every write-then-refresh branch.
        const fetchFirstPageDetail = (key: string): Promise<RedisKeyDetail> =>
          connectionService.withRedis(connectionId, (options) => redisClient.getKey(options, key), dbOptions);

        if (message.type === 'redisGet') {
          const key = String(message.key ?? '');
          const cursor =
            message.cursor !== undefined && message.cursor !== null ? String(message.cursor) : undefined;
          const rawCount = Number(message.count);
          const count = Number.isFinite(rawCount) && rawCount > 0 ? rawCount : undefined;
          const detail = await connectionService.withRedis(
            connectionId,
            (options) => redisClient.getKey(options, key, { cursor, count }),
            dbOptions
          );
          postKeyDetail(detail, cursor !== undefined);
          return;
        }

        if (message.type === 'redisSet') {
          const key = String(message.key ?? '');
          const keyType = parseKeyType(message.keyType);
          if (!keyType) {
            postError('Invalid key type for redisSet');
            return;
          }
          const delFields = Array.isArray(message.delFields)
            ? message.delFields.map((field) => String(field ?? ''))
            : [];

          await connectionService.withRedis(
            connectionId,
            (options) => redisClient.setKey(options, key, parseSetValue(message.value, keyType), keyType, delFields),
            dbOptions
          );

          postKeyDetail(await fetchFirstPageDetail(key), false);
          return;
        }

        if (message.type === 'redisXadd') {
          const key = String(message.key ?? '');
          const fields = (message.fields as Record<string, string>) ?? {};
          const entryId = message.entryId ? String(message.entryId) : '*';
          const trim = message.trim as { maxlen?: number; approximate?: boolean } | undefined;

          await connectionService.withRedis(
            connectionId,
            (options) => redisClient.xadd(options, key, fields, entryId, trim),
            dbOptions
          );

          postKeyDetail(await fetchFirstPageDetail(key), false);
          return;
        }

        if (message.type === 'redisMutate') {
          const key = String(message.key ?? '');
          const op = String(message.op ?? '');
          const executed = await executeRedisMutation(
            { connectionService, redisClient, connectionId, dbOptions },
            key,
            op,
            message
          );
          if (executed === 'invalid') {
            postError(`Invalid redisMutate operation: ${op}`);
            return;
          }
          if (executed === 'cancelled') {
            return;
          }
          postKeyDetail(await fetchFirstPageDetail(key), false);
          return;
        }

        if (message.type === 'redisCreateKey') {
          const key = String(message.key ?? '');
          const keyType = parseCreateKeyType(message.keyType);
          if (!key) {
            postError('Key name required');
            return;
          }
          if (!keyType) {
            postError('Invalid key type for redisCreateKey');
            return;
          }
          const rawTtl = Number(message.ttl);
          const ttlSeconds = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.floor(rawTtl) : undefined;

          await connectionService.withRedis(
            connectionId,
            (options) =>
              redisClient.createKey(options, key, keyType, parseCreateKeyValue(message.value, keyType), ttlSeconds),
            dbOptions
          );

          postKeyDetail(await fetchFirstPageDetail(key), false);
          return;
        }

        if (message.type === 'redisPersist') {
          const key = String(message.key ?? '');
          await connectionService.withRedis(
            connectionId,
            (options) => redisClient.persist(options, key),
            dbOptions
          );
          postKeyDetail(await fetchFirstPageDetail(key), false);
          return;
        }

        if (message.type === 'redisPubSubInit') {
          await connectionService.withRedis(connectionId, async (options) => {
            await pubSubManager.startSession(panelId, options, enqueuePubSubMessage);
          });
          return;
        }

        if (message.type === 'redisPubSubSubscribe') {
          const channel = String(message.channel ?? '');
          if (channel) {
            await pubSubManager.subscribe(panelId, channel);
          }
          return;
        }

        if (message.type === 'redisPubSubPsubscribe') {
          const pattern = String(message.pattern ?? '');
          if (pattern) {
            await pubSubManager.psubscribe(panelId, pattern);
          }
          return;
        }

        if (message.type === 'redisPubSubUnsubscribe') {
          const channel = String(message.channel ?? '');
          if (channel) {
            await pubSubManager.unsubscribe(panelId, channel);
          }
          return;
        }

        if (message.type === 'redisPubSubPunsubscribe') {
          const pattern = String(message.pattern ?? '');
          if (pattern) {
            await pubSubManager.punsubscribe(panelId, pattern);
          }
          return;
        }

        if (message.type === 'redisPubSubPublish') {
          const channel = String(message.channel ?? '');
          const msgPayload = String(message.message ?? '');
          if (channel) {
            const receivers = await connectionService.withRedis(connectionId, (options) =>
              redisClient.publish(options, channel, msgPayload)
            );
            panel.webview.postMessage({
              type: 'redisPubSubPublishResult',
              panelId,
              channel,
              receivers
            });
          }
          return;
        }

        if (message.type === 'redisSetTtl') {
          const key = String(message.key ?? '');
          const seconds = Number(message.seconds);
          if (!Number.isFinite(seconds) || seconds < 0) {
            postError('Invalid TTL seconds');
            return;
          }

          if (seconds === 0) {
            // EXPIRE 0 deletes the key immediately: confirm like a delete, and
            // skip the getKey refresh (the key is gone, it would just error).
            const confirmed = await vscode.window.showWarningMessage(
              t('Setting TTL to 0 deletes key "{key}" immediately. Continue?', { key }),
              { modal: true },
              t('Delete')
            );
            if (confirmed !== t('Delete')) {
              return;
            }
            await connectionService.withRedis(
              connectionId,
              (options) => redisClient.setTtl(options, key, 0),
              dbOptions
            );
            panel.webview.postMessage({ type: 'redisKeyDeleted', panelId, key });
            return;
          }

          await connectionService.withRedis(
            connectionId,
            (options) => redisClient.setTtl(options, key, seconds),
            dbOptions
          );

          postKeyDetail(await fetchFirstPageDetail(key), false);
          return;
        }

        if (message.type === 'redisDelete') {
          const key = String(message.key ?? '');
          const confirmed = await vscode.window.showWarningMessage(
            t('Delete Redis key "{key}"?', { key }),
            { modal: true },
            t('Delete')
          );
          if (confirmed !== t('Delete')) {
            return;
          }

          await connectionService.withRedis(
            connectionId,
            (options) => redisClient.deleteKey(options, key),
            dbOptions
          );
          // The webview removes the key from its list only after this
          // confirmation round-trip, so a cancelled dialog leaves the UI intact.
          panel.webview.postMessage({ type: 'redisKeyDeleted', panelId, key });
          return;
        }

        if (message.type === 'redisGetSlowLogs') {
          const count = Number(message.count ?? 100);
          const [slowLogs, clientList] = await Promise.all([
            connectionService.withRedis(connectionId, (options) => redisClient.getSlowLogs(options, count), dbOptions),
            connectionService.withRedis(connectionId, (options) => redisClient.getClientList(options), dbOptions).catch(() => [])
          ]);
          panel.webview.postMessage({
            type: 'redisSlowLogsResult',
            panelId,
            slowLogs,
            clientList
          });
          return;
        }

        if (message.type === 'redisResetSlowLogs') {
          await connectionService.withRedis(connectionId, (options) => redisClient.resetSlowLogs(options), dbOptions);
          const [slowLogs, clientList] = await Promise.all([
            connectionService.withRedis(connectionId, (options) => redisClient.getSlowLogs(options, 100), dbOptions),
            connectionService.withRedis(connectionId, (options) => redisClient.getClientList(options), dbOptions).catch(() => [])
          ]);
          panel.webview.postMessage({
            type: 'redisSlowLogsResult',
            panelId,
            slowLogs,
            clientList
          });
          return;
        }

        if (message.type === 'redisExecuteCli') {
          const rawCommand = String(message.command ?? '');
          const verdict = classifyCliCommand(parseCommandTokens(rawCommand));

          if (verdict.kind === 'reject') {
            // Never touches Redis: these commands would pollute or block the
            // shared pooled connection.
            panel.webview.postMessage({
              type: 'redisCliResult',
              panelId,
              command: rawCommand,
              result: `(blocked) ${verdict.reason}`,
              durationMs: 0,
              isError: true
            });
            return;
          }

          if (verdict.kind === 'confirm') {
            const runLabel = t('Run');
            const confirmed = await vscode.window.showWarningMessage(
              t('Run "{cmd}" on {label}? {reason}', {
                cmd: rawCommand,
                label: connection.label,
                reason: verdict.reason
              }),
              { modal: true },
              runLabel
            );
            if (confirmed !== runLabel) {
              panel.webview.postMessage({
                type: 'redisCliResult',
                panelId,
                command: rawCommand,
                result: '(cancelled)',
                durationMs: 0,
                isError: false,
                cancelled: true
              });
              return;
            }
          }

          const startTime = Date.now();
          const result = await connectionService.withRedis(
            connectionId,
            (options) => redisClient.executeRawCommand(options, rawCommand),
            dbOptions
          );
          const durationMs = Date.now() - startTime;
          panel.webview.postMessage({
            type: 'redisCliResult',
            panelId,
            command: rawCommand,
            result,
            durationMs,
            isError: result.startsWith('(error)')
          });
          return;
        }
      } catch (error) {
        postError(error instanceof Error ? error.message : String(error));
      }
    });

    panel.onDidDispose(() => {
      if (pubSubFlushTimer !== undefined) {
        clearTimeout(pubSubFlushTimer);
        pubSubFlushTimer = undefined;
      }
      pubSubBuffer = [];
      activePanels.delete(panelKey);
      unregisterRedisPanel(panelId);
      void pubSubManager.closeSession(panelId);
    });
  }
}

function parseKeyType(value: unknown): 'string' | 'hash' | undefined {
  if (value === 'string' || value === 'hash') {
    return value;
  }
  return undefined;
}

function parseCreateKeyType(value: unknown): RedisValueType | undefined {
  if (
    value === 'string' ||
    value === 'hash' ||
    value === 'list' ||
    value === 'set' ||
    value === 'zset' ||
    value === 'stream'
  ) {
    return value;
  }
  return undefined;
}

function parseCreateKeyValue(
  value: unknown,
  keyType: RedisValueType
): string | string[] | Record<string, string> | Array<{ member: string; score: number }> {
  if (keyType === 'string') {
    return typeof value === 'string' ? value : String(value ?? '');
  }
  if (keyType === 'hash' || keyType === 'stream') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`Field-value pairs required for ${keyType} keys`);
    }
    const record: Record<string, string> = {};
    for (const [field, fieldValue] of Object.entries(value as Record<string, unknown>)) {
      record[field] = String(fieldValue ?? '');
    }
    return record;
  }
  if (keyType === 'list' || keyType === 'set') {
    if (!Array.isArray(value)) {
      throw new Error(`Element list required for ${keyType} keys`);
    }
    return value.map((entry) => String(entry ?? ''));
  }
  // zset
  if (!Array.isArray(value)) {
    throw new Error('Member/score entries required for zset keys');
  }
  return value.map((entry) => {
    const item = entry as { member?: unknown; score?: unknown };
    return { member: String(item.member ?? ''), score: Number(item.score ?? 0) };
  });
}

const MUTATION_DELETE_OPS = new Set(['lremIndex', 'srem', 'zrem', 'xdel', 'hdel']);

interface RedisMutationContext {
  connectionService: ConnectionService;
  redisClient: RedisClient;
  connectionId: string;
  dbOptions: { database: string } | undefined;
}

/**
 * Executes one element-level mutation (RD-04). Delete-type ops go through a
 * modal confirmation first, matching the redisDelete flow.
 */
async function executeRedisMutation(
  context: RedisMutationContext,
  key: string,
  op: string,
  message: RedisMessage
): Promise<'ok' | 'cancelled' | 'invalid'> {
  const { connectionService, redisClient, connectionId, dbOptions } = context;

  const asStrings = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((entry) => String(entry ?? '')) : [];

  let run: ((options: Parameters<RedisClient['getKey']>[0]) => Promise<void>) | undefined;

  switch (op) {
    case 'lpush':
    case 'rpush': {
      const values = asStrings(message.values);
      run = (options) => redisClient.listPush(options, key, values, op === 'lpush');
      break;
    }
    case 'lset': {
      const index = Number(message.index);
      const value = String(message.value ?? '');
      if (!Number.isInteger(index)) {
        return 'invalid';
      }
      run = (options) => redisClient.listSet(options, key, index, value);
      break;
    }
    case 'lremIndex': {
      const index = Number(message.index);
      if (!Number.isInteger(index)) {
        return 'invalid';
      }
      run = (options) => redisClient.listRemoveAt(options, key, index);
      break;
    }
    case 'sadd': {
      const members = asStrings(message.members);
      run = (options) => redisClient.setAdd(options, key, members);
      break;
    }
    case 'srem': {
      const members = asStrings(message.members);
      run = (options) => redisClient.setRemove(options, key, members);
      break;
    }
    case 'zadd': {
      const rawEntries = Array.isArray(message.entries) ? message.entries : [];
      const entries = rawEntries.map((entry) => {
        const item = entry as { member?: unknown; score?: unknown };
        return { member: String(item.member ?? ''), score: Number(item.score ?? 0) };
      });
      run = (options) => redisClient.zsetAdd(options, key, entries);
      break;
    }
    case 'zrem': {
      const members = asStrings(message.members);
      run = (options) => redisClient.zsetRemove(options, key, members);
      break;
    }
    case 'xdel': {
      const entryIds = asStrings(message.entryIds);
      run = (options) => redisClient.streamDelete(options, key, entryIds);
      break;
    }
    case 'hset': {
      const fields = message.fields;
      if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
        return 'invalid';
      }
      const record: Record<string, string> = {};
      for (const [field, fieldValue] of Object.entries(fields as Record<string, unknown>)) {
        record[field] = String(fieldValue ?? '');
      }
      run = (options) => redisClient.setKey(options, key, record, 'hash');
      break;
    }
    case 'hdel': {
      const fields = asStrings(message.fields);
      if (fields.length === 0) {
        return 'invalid';
      }
      run = (options) => redisClient.setKey(options, key, {}, 'hash', fields);
      break;
    }
    default:
      return 'invalid';
  }

  if (run === undefined) {
    return 'invalid';
  }

  if (MUTATION_DELETE_OPS.has(op)) {
    const confirmed = await vscode.window.showWarningMessage(
      t('Remove the selected element(s) from "{key}"?', { key }),
      { modal: true },
      t('Delete')
    );
    if (confirmed !== t('Delete')) {
      return 'cancelled';
    }
  }

  const runMutation = run;
  await connectionService.withRedis(connectionId, (options) => runMutation(options), dbOptions);
  return 'ok';
}

function parseSetValue(
  value: unknown,
  keyType: RedisValueType
): string | Record<string, string> {
  if (keyType === 'string') {
    return typeof value === 'string' ? value : String(value ?? '');
  }

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record: Record<string, string> = {};
    for (const [field, fieldValue] of Object.entries(value as Record<string, unknown>)) {
      record[field] = String(fieldValue ?? '');
    }
    return record;
  }

  throw new Error('Hash value required for hash keys');
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
