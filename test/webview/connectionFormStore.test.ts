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

  describe('form validation', () => {
    function fillValidPg(store: ReturnType<typeof useConnectionFormStore>): void {
      store.hydrate({
        label: 'PG',
        driver: 'postgresql',
        host: 'db.local',
        port: 5432,
        database: 'app',
        username: 'postgres'
      });
    }

    it('accepts a fully filled postgresql form', () => {
      const store = useConnectionFormStore();
      fillValidPg(store);
      expect(store.validate()).toBe(true);
      expect(store.state.errors).toEqual([]);
    });

    it('flags empty label, host, database, and username', () => {
      const store = useConnectionFormStore();
      store.hydrate({ label: '', driver: 'postgresql', host: '  ', database: ' ', username: '' } as any);
      expect(store.validate()).toBe(false);
      const fields = store.state.errors.map((e) => e.field);
      expect(fields).toContain('label');
      expect(fields).toContain('host');
      expect(fields).toContain('database');
      expect(fields).toContain('username');
      expect(store.errorKeyFor('label')).toBe('connectionForm.validation.labelRequired');
    });

    it('rejects out-of-range and non-integer ports', () => {
      const store = useConnectionFormStore();
      fillValidPg(store);
      for (const bad of [0, -5, 65536, 1.5, Number.NaN]) {
        store.state.port = bad as number;
        expect(store.validate(), `port ${bad}`).toBe(false);
        expect(store.errorKeyFor('port')).toBe('connectionForm.validation.portRange');
      }
      store.state.port = 65535;
      expect(store.validate()).toBe(true);
    });

    it('skips database and username requirements for redis', () => {
      const store = useConnectionFormStore();
      store.hydrate({ label: 'Cache', driver: 'redis', host: 'redis.local', port: 6379 });
      store.state.database = '';
      store.state.username = '';
      expect(store.validate()).toBe(true);
    });

    it('requires ssh host, username, and private key path when the tunnel is enabled', () => {
      const store = useConnectionFormStore();
      fillValidPg(store);
      store.state.ssh.enabled = true;
      store.state.ssh.auth = 'privateKey';
      expect(store.validate()).toBe(false);
      const fields = store.state.errors.map((e) => e.field);
      expect(fields).toEqual(expect.arrayContaining(['sshHost', 'sshUsername', 'sshPrivateKeyPath']));

      store.state.ssh.host = 'bastion';
      store.state.ssh.username = 'ubuntu';
      store.state.ssh.privateKeyPath = '~/.ssh/id_ed25519';
      expect(store.validate()).toBe(true);

      // Password auth does not require a key path.
      store.state.ssh.auth = 'password';
      store.state.ssh.privateKeyPath = '';
      expect(store.validate()).toBe(true);
    });

    it('clears a single field error once the field is edited', () => {
      const store = useConnectionFormStore();
      store.validate();
      expect(store.state.errors.length).toBeGreaterThan(1);
      const before = store.state.errors.length;
      store.clearFieldError('label');
      expect(store.state.errors.length).toBe(before - 1);
      expect(store.errorKeyFor('label')).toBeUndefined();
    });
  });
});
