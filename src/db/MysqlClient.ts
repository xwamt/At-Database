import type { DbClient, DbConnectOptions } from './DbClient';
import type { QueryResult, TableStructure } from './types';

export class MysqlClient implements DbClient {
  async testConnection(_options: DbConnectOptions): Promise<void> {
    throw new Error('not implemented');
  }

  async executeQuery(_options: DbConnectOptions, _sql: string): Promise<QueryResult> {
    throw new Error('not implemented');
  }

  async executeUpdate(
    _options: DbConnectOptions,
    _sql: string,
    _params: unknown[]
  ): Promise<number> {
    throw new Error('not implemented');
  }

  async listDatabases(_options: DbConnectOptions): Promise<string[]> {
    throw new Error('not implemented');
  }

  async listTables(_options: DbConnectOptions, _database: string): Promise<string[]> {
    throw new Error('not implemented');
  }

  async listColumns(
    _options: DbConnectOptions,
    _database: string,
    _table: string
  ): Promise<Array<{ name: string; dataType: string }>> {
    throw new Error('not implemented');
  }

  async getTableStructure(
    _options: DbConnectOptions,
    _database: string,
    _table: string
  ): Promise<TableStructure> {
    throw new Error('not implemented');
  }
}
