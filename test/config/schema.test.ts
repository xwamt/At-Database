import { describe, expect, it } from 'vitest';
import { parseConnectionConfig, parseConnectionConfigList } from '../../src/config/schema';

describe('parseConnectionConfig', () => {
  it('parses postgresql connection without secrets', () => {
    const config = parseConnectionConfig({
      id: 'pg-1',
      label: 'local',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: false
    });
    expect(config.driver).toBe('postgresql');
    expect(config.port).toBe(5432);
  });

  it('parses mysql connection', () => {
    const config = parseConnectionConfig({
      id: 'mysql-1',
      label: 'mysql-local',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'app',
      username: 'root',
      ssl: false
    });
    expect(config.driver).toBe('mysql');
    expect(config.port).toBe(3306);
  });

  it('parses redis connection with db index', () => {
    const config = parseConnectionConfig({
      id: 'r1',
      label: 'redis',
      driver: 'redis',
      host: '127.0.0.1',
      port: 6379,
      database: '0',
      ssl: false
    });
    expect(config.driver).toBe('redis');
    expect(config.database).toBe('0');
    expect(config.port).toBe(6379);
  });

  it('parses ssh tunnel config without secrets', () => {
    const config = parseConnectionConfig({
      id: 'pg-ssh',
      label: 'pg via ssh',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: false,
      ssh: {
        enabled: true,
        host: 'bastion.example.com',
        port: 22,
        username: 'deploy',
        auth: 'password'
      }
    });
    expect(config.driver).toBe('postgresql');
    expect(config.ssh?.enabled).toBe(true);
    expect(config.ssh?.host).toBe('bastion.example.com');
    expect(config.ssh?.auth).toBe('password');
  });

  it('rejects postgresql without database', () => {
    expect(() =>
      parseConnectionConfig({
        id: 'pg-1',
        label: 'local',
        driver: 'postgresql',
        host: '127.0.0.1',
        port: 5432,
        username: 'postgres',
        ssl: false
      })
    ).toThrow();
  });

  it('defaults sslAllowInvalidCert to false', () => {
    const config = parseConnectionConfig({
      id: 'c1',
      label: 'local',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres'
    });

    expect(config.sslAllowInvalidCert).toBe(false);
  });
});
