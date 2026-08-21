import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useConnectionFormStore } from '../../webview/stores/connectionForm';

describe('useConnectionFormStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('initializes with default postgresql state and empty host placeholder', () => {
    const store = useConnectionFormStore();
    expect(store.state.driver).toBe('postgresql');
    expect(store.state.host).toBe('');
    expect(store.state.port).toBe(5432);
    expect(store.state.database).toBe('postgres');
    expect(store.state.username).toBe('postgres');
    expect(store.state.ssl).toBe(false);
    expect(store.state.sslAllowInvalidCert).toBe(false);

    // If host is left empty, payload should fall back to 127.0.0.1
    expect(store.payload().host).toBe('127.0.0.1');
  });

  it('switches driver and updates default ports and databases', () => {
    const store = useConnectionFormStore();
    store.setDriver('mysql');
    expect(store.state.driver).toBe('mysql');
    expect(store.state.port).toBe(3306);
    expect(store.state.database).toBe('mysql');
    expect(store.state.username).toBe('root');

    store.setDriver('redis');
    expect(store.state.driver).toBe('redis');
    expect(store.state.port).toBe(6379);
    expect(store.state.database).toBe('0');
    expect(store.state.username).toBe('');
  });

  it('hydrates initial connection payload correctly', () => {
    const store = useConnectionFormStore();
    store.hydrate({
      label: 'Production Redis',
      driver: 'redis',
      host: '10.0.0.8',
      port: 6380,
      database: '2',
      ssl: true,
      sslAllowInvalidCert: true,
      ssh: {
        enabled: true,
        host: 'bastion',
        port: 2222,
        username: 'admin',
        auth: 'password',
        privateKeyPath: ''
      }
    });

    expect(store.state.label).toBe('Production Redis');
    expect(store.state.driver).toBe('redis');
    expect(store.state.host).toBe('10.0.0.8');
    expect(store.state.port).toBe(6380);
    expect(store.state.database).toBe('2');
    expect(store.state.ssl).toBe(true);
    expect(store.state.sslAllowInvalidCert).toBe(true);
    expect(store.state.ssh.enabled).toBe(true);
    expect(store.state.ssh.host).toBe('bastion');
    expect(store.state.ssh.port).toBe(2222);
  });

  it('constructs submission payload including ssl flags and ssh config', () => {
    const store = useConnectionFormStore();
    store.hydrate({
      label: 'Secure PG',
      driver: 'postgresql',
      host: 'pg.internal',
      port: 5432,
      database: 'secure_db',
      username: 'app_user',
      ssl: true,
      sslAllowInvalidCert: false
    });
    store.state.password = 'secret';

    const payload = store.payload();
    expect(payload.label).toBe('Secure PG');
    expect(payload.driver).toBe('postgresql');
    expect(payload.database).toBe('secure_db');
    expect(payload.password).toBe('secret');
    expect(payload.ssl).toBe(true);
    expect(payload.sslAllowInvalidCert).toBe(false);
  });
});
