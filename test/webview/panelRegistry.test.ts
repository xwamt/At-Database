import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  getQueryPanel,
  registerQueryPanel,
  unregisterQueryPanel
} from '../../src/webview/panelRegistry';

function cleanup(ids: string[]): void {
  for (const id of ids) {
    unregisterQueryPanel(id);
  }
}

describe('panelRegistry', () => {
  it('registers and retrieves query panel metadata', () => {
    const panelId = 'panel-a';
    const connection: ConnectionConfig = {
      id: 'conn-a',
      label: 'Local PG',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: false,
      sslAllowInvalidCert: false
    };

    registerQueryPanel(panelId, connection);
    expect(getQueryPanel(panelId)?.connectionId).toBe('conn-a');

    cleanup([panelId]);
  });

  it('throws MAX_PANELS when registry size exceeds eight', () => {
    const ids = Array.from({ length: 9 }, (_, index) => `panel-${index + 1}`);
    const connection: ConnectionConfig = {
      id: 'conn-limit',
      label: 'Limit',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: false,
      sslAllowInvalidCert: false
    };

    for (const panelId of ids.slice(0, 8)) {
      registerQueryPanel(panelId, connection);
    }

    expect(() => registerQueryPanel(ids[8], connection)).toThrowError('MAX_PANELS');

    cleanup(ids);
  });

  it('unregisters query panels', () => {
    const panelId = 'panel-gone';
    const connection: ConnectionConfig = {
      id: 'conn-remove',
      label: 'Remove',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: false,
      sslAllowInvalidCert: false
    };

    registerQueryPanel(panelId, connection);
    unregisterQueryPanel(panelId);
    expect(getQueryPanel(panelId)).toBeUndefined();
  });
});
