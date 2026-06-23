import { Client } from 'pg';
import type { ConnectionConfig } from '../config/schema';
import { ensureSelectLimit } from './queryGuard';
import type { QueryResult } from './types';

export interface PgConnectOptions {
  config: ConnectionConfig;
  password?: string;
  timeoutMs?: number;
}

export class PgClient {
  async testConnection(options: PgConnectOptions): Promise<void> {
    const client = await this.connect(options);
    try {
      await client.query('SELECT 1');
    } finally {
      await client.end();
    }
  }

  async executeQuery(options: PgConnectOptions, sql: string): Promise<QueryResult> {
    const safeSql = ensureSelectLimit(sql);
    const client = await this.connect(options);
    try {
      const result = await client.query(safeSql);
      const columns = (result.fields ?? []).map((f) => ({
        name: f.name,
        dataType: String(f.dataTypeID)
      }));
      const rows = (result.rows ?? []) as Record<string, unknown>[];
      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated: rows.length >= 1000
      };
    } finally {
      await client.end();
    }
  }

  async listDatabases(options: PgConnectOptions): Promise<string[]> {
    const client = await this.connect(options);
    try {
      const result = await client.query(
        "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"
      );
      return result.rows.map((r) => String(r.datname));
    } finally {
      await client.end();
    }
  }

  async listTables(options: PgConnectOptions, database: string): Promise<string[]> {
    const client = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
         ORDER BY table_name`
      );
      return result.rows.map((r) => String(r.table_name));
    } finally {
      await client.end();
    }
  }

  private async connect(options: PgConnectOptions): Promise<Client> {
    const { config, password, timeoutMs = 30_000 } = options;
    const client = new Client({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: password ?? '',
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: timeoutMs
    });
    await client.connect();
    return client;
  }
}
