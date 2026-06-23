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
