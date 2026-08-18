import { describe, expect, it } from 'vitest';
import { ConnectionManager } from '../../src/config/ConnectionManager';

describe('ConnectionManager ssh secrets', () => {
  it('stores ssh password separately from db password', async () => {
    const store = new Map<string, unknown>();
    const secrets = new Map<string, string>();
    const manager = new ConnectionManager(
      {
        get: (key, def) => (store.get(key) as never) ?? def,
        update: async (key, value) => {
          store.set(key, value);
        }
      },
      {
        get: async (key) => secrets.get(key),
        store: async (key, value) => {
          secrets.set(key, value);
        },
        delete: async (key) => {
          secrets.delete(key);
        }
      }
    );

    await manager.saveConnection(
      {
        id: 'c1',
        label: 'x',
        driver: 'postgresql',
        host: 'h',
        port: 5432,
        database: 'd',
        username: 'u',
        ssl: false,
        sslAllowInvalidCert: false
      },
      'db-pass'
    );
    await manager.saveSshPassword('c1', 'ssh-pass');

    expect(await manager.getPassword('c1')).toBe('db-pass');
    expect(await manager.getSshPassword('c1')).toBe('ssh-pass');
  });
});
