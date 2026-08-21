import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  getRedisPanel,
  registerRedisPanel,
  unregisterRedisPanel
} from '../../src/webview/redisPanelRegistry';

function cleanup(ids: string[]): void {
  for (const id of ids) {
    unregisterRedisPanel(id);
  }
}

describe('redisPanelRegistry', () => {
  it('registers and retrieves redis panel metadata', () => {
    const panelId = 'redis-panel-a';
    const connection: ConnectionConfig = {
      id: 'conn-redis-a',
      label: 'Local Redis',
      driver: 'redis',
      host: '127.0.0.1',
      port: 6379,
      database: '0',
      ssl: false,
      sslAllowInvalidCert: false
    };

    registerRedisPanel(panelId, connection);
    expect(getRedisPanel(panelId)?.connectionId).toBe('conn-redis-a');

    cleanup([panelId]);
  });

  it('throws MAX_PANELS when registry size exceeds limit', () => {
    const ids = Array.from({ length: 17 }, (_, index) => `redis-panel-${index + 1}`);
    const connection: ConnectionConfig = {
      id: 'conn-redis-limit',
      label: 'Limit',
      driver: 'redis',
      host: '127.0.0.1',
      port: 6379,
      database: '0',
      ssl: false,
      sslAllowInvalidCert: false
    };

    for (const panelId of ids.slice(0, 16)) {
      registerRedisPanel(panelId, connection);
    }

    expect(() => registerRedisPanel(ids[16], connection)).toThrowError('MAX_PANELS');

    cleanup(ids);
  });

  it('unregisters redis panels', () => {
    const panelId = 'redis-panel-gone';
    const connection: ConnectionConfig = {
      id: 'conn-redis-remove',
      label: 'Remove',
      driver: 'redis',
      host: '127.0.0.1',
      port: 6379,
      database: '0',
      ssl: false,
      sslAllowInvalidCert: false
    };

    registerRedisPanel(panelId, connection);
    unregisterRedisPanel(panelId);
    expect(getRedisPanel(panelId)).toBeUndefined();
  });
});
