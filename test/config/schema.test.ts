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

  it('rejects unsupported driver in M1', () => {
    expect(() =>
      parseConnectionConfig({
        id: 'r1',
        label: 'redis',
        driver: 'redis',
        host: '127.0.0.1',
        port: 6379
      })
    ).toThrow();
  });
});
