import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { RedisClient } from '../db/RedisClient';
import { RedisPubSubManager } from '../db/RedisPubSubManager';
import type { RedisPubSubMessage, RedisValueType } from '../db/redisTypes';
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

        if (message.type === 'redisGet') {
          const key = String(message.key ?? '');
          const detail = await connectionService.withRedis(
            connectionId,
            (options) => redisClient.getKey(options, key),
            dbOptions
          );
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
            elementCount: detail.elementCount
          });
          return;
        }

        if (message.type === 'redisSet') {
          const key = String(message.key ?? '');
          const keyType = parseKeyType(message.keyType);
          if (!keyType) {
            postError('Invalid key type for redisSet');
            return;
          }

          await connectionService.withRedis(
            connectionId,
            (options) => redisClient.setKey(options, key, parseSetValue(message.value, keyType), keyType),
            dbOptions
          );

          const detail = await connectionService.withRedis(
            connectionId,
            (options) => redisClient.getKey(options, key),
            dbOptions
          );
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
            elementCount: detail.elementCount
          });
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

          const detail = await connectionService.withRedis(
            connectionId,
            (options) => redisClient.getKey(options, key),
            dbOptions
          );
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
            elementCount: detail.elementCount
          });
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

          await connectionService.withRedis(
            connectionId,
            (options) => redisClient.setTtl(options, key, seconds),
            dbOptions
          );

          const detail = await connectionService.withRedis(
            connectionId,
            (options) => redisClient.getKey(options, key),
            dbOptions
          );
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
            elementCount: detail.elementCount
          });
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
