import { describe, expect, it } from 'vitest';
import { parsePayloadToConfig } from '../../src/webview/ConnectionFormPanel';

describe('parsePayloadToConfig', () => {
  it('parses mysql payload from webview with disabled ssh and empty ssh fields', () => {
    const payload = {
      label: 'mysql-local',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'mysql',
      username: 'root',
      password: '',
      ssl: false,
      sslAllowInvalidCert: false,
      ssh: {
        enabled: false,
        host: '',
        port: 22,
        username: '',
        auth: 'password',
        privateKeyPath: ''
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.driver).toBe('mysql');
    expect(config.label).toBe('mysql-local');
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3306);
    expect(config.database).toBe('mysql');
    expect(config.username).toBe('root');
    expect(config.ssl).toBe(false);
    expect(config.sslAllowInvalidCert).toBe(false);
    expect(config.ssh).toBeUndefined();
  });

  it('parses postgresql payload with disabled ssh and falls back to 127.0.0.1 for empty host', () => {
    const payload = {
      label: 'pg-local',
      driver: 'postgresql',
      host: '',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: true,
      sslAllowInvalidCert: true,
      ssh: {
        enabled: false,
        host: '',
        port: 22,
        username: '',
        auth: 'password'
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.driver).toBe('postgresql');
    expect(config.host).toBe('127.0.0.1');
    expect(config.ssl).toBe(true);
    expect(config.sslAllowInvalidCert).toBe(true);
    expect(config.ssh).toBeUndefined();
  });

  it('parses enabled ssh tunnel with privateKey auth', () => {
    const payload = {
      label: 'remote-pg',
      driver: 'postgresql',
      host: 'internal.db',
      port: 5432,
      database: 'production',
      username: 'app',
      ssl: false,
      ssh: {
        enabled: true,
        host: 'bastion.example.com',
        port: 2222,
        username: 'ops',
        auth: 'privateKey',
        privateKeyPath: '/home/user/.ssh/id_rsa'
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.ssh).toBeDefined();
    expect(config.ssh?.enabled).toBe(true);
    expect(config.ssh?.host).toBe('bastion.example.com');
    expect(config.ssh?.port).toBe(2222);
    expect(config.ssh?.username).toBe('ops');
    expect(config.ssh?.auth).toBe('privateKey');
    expect(config.ssh?.privateKeyPath).toBe('/home/user/.ssh/id_rsa');
  });

  it('parses enabled ssh tunnel with password auth', () => {
    const payload = {
      label: 'remote-mysql',
      driver: 'mysql',
      host: '10.0.0.5',
      port: 3306,
      database: 'shop',
      username: 'shop_user',
      ssl: false,
      ssh: {
        enabled: true,
        host: 'jump.example.com',
        port: 22,
        username: 'jump_user',
        auth: 'password'
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.ssh).toBeDefined();
    expect(config.ssh?.enabled).toBe(true);
    expect(config.ssh?.auth).toBe('password');
  });

  it('throws descriptive error on missing required label', () => {
    const payload = {
      label: '',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'app',
      username: 'root'
    };

    expect(() => parsePayloadToConfig(payload)).toThrow();
  });
});
