import type { ConnectionService } from '../ConnectionService';
import type { DbClient, SupportedDriver } from '../DbClient';
import type { QueryResult } from '../types';

export interface ProcessItem {
  id: string | number;
  user: string;
  host: string;
  db: string;
  command: string;
  time: number;
  state: string;
  info: string;
}

export interface SlowQueryDigest {
  digest: string;
  query: string;
  execCount: number;
  totalTimeMs: number;
  avgTimeMs: number;
  lockTimeMs: number;
  rowsExamined: number;
  rowsSent: number;
}

export interface SlowQueryDiagnostics {
  processes: ProcessItem[];
  slowQueries: SlowQueryDigest[];
  hasDigestSupport: boolean;
  digestNotice?: string;
}

export class SlowQueryService {
  constructor(
    private connectionService: ConnectionService,
    private getClient: (driver: SupportedDriver) => DbClient
  ) {}

  async getDiagnostics(
    connectionId: string,
    driver: 'postgresql' | 'mysql'
  ): Promise<SlowQueryDiagnostics> {
    if (driver === 'mysql') {
      return this.getMysqlDiagnostics(connectionId);
    }
    return this.getPgDiagnostics(connectionId);
  }

  async killProcess(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    processId: string | number,
    mode: 'query' | 'connection' = 'query'
  ): Promise<void> {
    const client = this.getClient(driver);
    await this.connectionService.withSql(connectionId, async (options) => {
      if (driver === 'mysql') {
        const sql = mode === 'query' ? `KILL QUERY ${Number(processId)}` : `KILL ${Number(processId)}`;
        await client.executeQuery(options, sql);
      } else {
        const sql =
          mode === 'query'
            ? `SELECT pg_cancel_backend(${Number(processId)}) AS result`
            : `SELECT pg_terminate_backend(${Number(processId)}) AS result`;
        await client.executeQuery(options, sql);
      }
    });
  }

  private async getMysqlDiagnostics(connectionId: string): Promise<SlowQueryDiagnostics> {
    const client = this.getClient('mysql');
    return this.connectionService.withSql(connectionId, async (options) => {
      // 1. Processlist
      let processResult: QueryResult;
      try {
        processResult = await client.executeQuery(options, 'SHOW FULL PROCESSLIST');
      } catch {
        processResult = await client.executeQuery(
          options,
          'SELECT ID as Id, USER as User, HOST as Host, DB as db, COMMAND as Command, TIME as Time, STATE as State, INFO as Info FROM information_schema.processlist'
        );
      }

      const processes: ProcessItem[] = processResult.rows.map((row) => ({
        id: String(row.Id ?? row.id ?? ''),
        user: String(row.User ?? row.user ?? ''),
        host: String(row.Host ?? row.host ?? ''),
        db: String(row.Db ?? row.db ?? ''),
        command: String(row.Command ?? row.command ?? ''),
        time: Number(row.Time ?? row.time ?? 0),
        state: String(row.State ?? row.state ?? ''),
        info: String(row.Info ?? row.info ?? '')
      }));

      // 2. Slow query digest
      let slowQueries: SlowQueryDigest[] = [];
      let hasDigestSupport = true;
      let digestNotice: string | undefined;

      try {
        const digestResult = await client.executeQuery(
          options,
          `SELECT
            DIGEST as digest,
            DIGEST_TEXT as query,
            COUNT_STAR as execCount,
            ROUND(SUM_TIMER_WAIT / 1000000000, 2) as totalTimeMs,
            ROUND(AVG_TIMER_WAIT / 1000000000, 2) as avgTimeMs,
            ROUND(SUM_LOCK_TIME / 1000000000, 2) as lockTimeMs,
            SUM_ROWS_EXAMINED as rowsExamined,
            SUM_ROWS_SENT as rowsSent
          FROM performance_schema.events_statements_summary_by_digest
          WHERE SCHEMA_NAME IS NOT NULL AND DIGEST_TEXT IS NOT NULL
          ORDER BY SUM_TIMER_WAIT DESC
          LIMIT 50`
        );

        slowQueries = digestResult.rows.map((row) => ({
          digest: String(row.digest ?? ''),
          query: String(row.query ?? ''),
          execCount: Number(row.execCount ?? 0),
          totalTimeMs: Number(row.totalTimeMs ?? 0),
          avgTimeMs: Number(row.avgTimeMs ?? 0),
          lockTimeMs: Number(row.lockTimeMs ?? 0),
          rowsExamined: Number(row.rowsExamined ?? 0),
          rowsSent: Number(row.rowsSent ?? 0)
        }));
      } catch (err) {
        hasDigestSupport = false;
        digestNotice = 'MySQL performance_schema is not enabled or accessible.';
      }

      return {
        processes,
        slowQueries,
        hasDigestSupport,
        digestNotice
      };
    });
  }

  private async getPgDiagnostics(connectionId: string): Promise<SlowQueryDiagnostics> {
    const client = this.getClient('postgresql');
    return this.connectionService.withSql(connectionId, async (options) => {
      // 1. Processlist from pg_stat_activity
      const processResult = await client.executeQuery(
        options,
        `SELECT
          pid,
          usename as "user",
          client_addr::text as "host",
          datname as "db",
          state as "state",
          EXTRACT(EPOCH FROM (NOW() - query_start))::integer as "time",
          query as "info",
          backend_type as "command"
        FROM pg_stat_activity
        WHERE pid <> pg_backend_pid()
        ORDER BY query_start ASC NULLS LAST`
      );

      const processes: ProcessItem[] = processResult.rows.map((row) => ({
        id: String(row.pid ?? ''),
        user: String(row.user ?? ''),
        host: String(row.host ?? ''),
        db: String(row.db ?? ''),
        command: String(row.command ?? ''),
        time: Math.max(0, Number(row.time ?? 0)),
        state: String(row.state ?? ''),
        info: String(row.info ?? '')
      }));

      // 2. Slow query digest from pg_stat_statements
      let slowQueries: SlowQueryDigest[] = [];
      let hasDigestSupport = true;
      let digestNotice: string | undefined;

      try {
        const digestResult = await client.executeQuery(
          options,
          `SELECT
            queryid::text as digest,
            query,
            calls as "execCount",
            ROUND(total_exec_time::numeric, 2) as "totalTimeMs",
            ROUND(mean_exec_time::numeric, 2) as "avgTimeMs",
            0 as "lockTimeMs",
            rows as "rowsSent",
            0 as "rowsExamined"
          FROM pg_stat_statements
          ORDER BY total_exec_time DESC
          LIMIT 50`
        );

        slowQueries = digestResult.rows.map((row) => ({
          digest: String(row.digest ?? ''),
          query: String(row.query ?? ''),
          execCount: Number(row.execCount ?? 0),
          totalTimeMs: Number(row.totalTimeMs ?? 0),
          avgTimeMs: Number(row.avgTimeMs ?? 0),
          lockTimeMs: 0,
          rowsExamined: 0,
          rowsSent: Number(row.rowsSent ?? 0)
        }));
      } catch {
        hasDigestSupport = false;
        digestNotice = 'PostgreSQL pg_stat_statements extension is not enabled in this database.';
      }

      return {
        processes,
        slowQueries,
        hasDigestSupport,
        digestNotice
      };
    });
  }
}
