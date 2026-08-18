import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { RedisClient } from '../db/RedisClient';
import { RedisPubSubManager } from '../db/RedisPubSubManager';
import type { RedisValueType } from '../db/redisTypes';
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
}

const pubSubManager = new RedisPubSubManager();

export class RedisBrowserPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    connectionService: ConnectionService,
    redisClient: RedisClient,
    initialKey?: string
  ): void {
    const panelId = randomUUID();
    try {
      registerRedisPanel(panelId, connection);
    } catch (error) {
      if (error instanceof Error && error.message === 'MAX_PANELS') {
        void vscode.window.showWarningMessage(
          t('AT Database supports up to 4 Redis browser panels. Close an existing tab and try again.')
        );
        return;
      }
      throw error;
    }

    const panel = vscode.window.createWebviewPanel(
      'dbRedisBrowser',
      t('Redis: {label}', { label: connection.label }),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    registerPanel(panel);
    const themeClass = themeBodyClass();
    const initialKeyAttr = initialKey ? ` data-initial-key="${escapeAttr(initialKey)}"` : '';

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'redis-browser.js'),
        styles: webviewStyles(context, 'redis-browser')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-connection-id="${escapeAttr(connection.id)}" data-connection-label="${escapeAttr(connection.label)}"${initialKeyAttr}`,
        strings: getAllWebviewStrings()
      }
    );

    const postError = (message: string): void => {
      panel.webview.postMessage({ type: 'redisError', panelId, message });
    };

    panel.webview.onDidReceiveMessage(async (message: RedisMessage) => {
      if (message.panelId !== undefined && message.panelId !== panelId) {
        return;
      }

      const connectionId = String(message.connectionId ?? '');
      if (connectionId !== connection.id) {
        return;
      }

      try {
        if (message.type === 'redisScan') {
          const pattern = String(message.pattern ?? '*');
          const cursor = String(message.cursor ?? '0');
          const result = await connectionService.withRedis(connectionId, (options) =>
            redisClient.scanKeys(options, pattern, cursor)
          );
          panel.webview.postMessage({
            type: 'redisScanResult',
            panelId,
            keys: result.keys,
            cursor: result.cursor
          });
          return;
        }

        if (message.type === 'redisGet') {
          const key = String(message.key ?? '');
          const detail = await connectionService.withRedis(connectionId, (options) =>
            redisClient.getKey(options, key)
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
            byteLength: detail.byteLength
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

          await connectionService.withRedis(connectionId, (options) =>
            redisClient.setKey(options, key, parseSetValue(message.value, keyType), keyType)
          );

          const detail = await connectionService.withRedis(connectionId, (options) =>
            redisClient.getKey(options, key)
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
            byteLength: detail.byteLength
          });
          return;
        }

        if (message.type === 'redisXadd') {
          const key = String(message.key ?? '');
          const fields = (message.fields as Record<string, string>) ?? {};
          const entryId = message.entryId ? String(message.entryId) : '*';
          const trim = message.trim as { maxlen?: number; approximate?: boolean } | undefined;

          await connectionService.withRedis(connectionId, (options) =>
            redisClient.xadd(options, key, fields, entryId, trim)
          );

          const detail = await connectionService.withRedis(connectionId, (options) =>
            redisClient.getKey(options, key)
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
            byteLength: detail.byteLength
          });
          return;
        }

        if (message.type === 'redisPubSubInit') {
          await connectionService.withRedis(connectionId, async (options) => {
            await pubSubManager.startSession(panelId, options, (msg) => {
              panel.webview.postMessage({
                type: 'redisPubSubMessage',
                panelId,
                payload: msg
              });
            });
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

          await connectionService.withRedis(connectionId, (options) =>
            redisClient.setTtl(options, key, seconds)
          );

          const detail = await connectionService.withRedis(connectionId, (options) =>
            redisClient.getKey(options, key)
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
            byteLength: detail.byteLength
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

          await connectionService.withRedis(connectionId, (options) =>
            redisClient.deleteKey(options, key)
          );
          return;
        }
      } catch (error) {
        postError(error instanceof Error ? error.message : String(error));
      }
    });

    panel.onDidDispose(() => {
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
