import { describe, expect, it } from 'vitest';
import { createDbClient } from '../../src/db/DbClient';
import { MysqlClient } from '../../src/db/MysqlClient';
import { PgClient } from '../../src/db/PgClient';

describe('createDbClient', () => {
  it('creates PgClient for postgresql driver', () => {
    const client = createDbClient('postgresql');
    expect(client).toBeInstanceOf(PgClient);
  });

  it('creates MysqlClient for mysql driver', () => {
    const client = createDbClient('mysql');
    expect(client).toBeInstanceOf(MysqlClient);
  });
});

describe('MysqlClient stub', () => {
  it('throws not implemented for methods', async () => {
    const client = new MysqlClient();
    await expect(
      client.testConnection({
        config: {
          id: 'x',
          label: 'x',
          driver: 'postgresql',
          host: '127.0.0.1',
          port: 5432,
          database: 'postgres',
          username: 'postgres',
          ssl: false
        }
      })
    ).rejects.toThrow('not implemented');
  });
});
