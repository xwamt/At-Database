import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import {
  AT_SERIES_PROTOCOL_VERSION,
  AT_SERIES_TOKEN_HEADER,
  BRIDGE_HOST,
  BRIDGE_MAX_BODY_BYTES,
  createBridgeToken,
  FsBridgePublisher,
  timingSafeEqualToken,
  type BridgeTargetSummary,
  type HostApp
} from '@at-series/mcp-hub';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { createDbClient } from '../db/DbClient';
import type { RedisClient } from '../db/RedisClient';
import type { SlowQueryService } from '../db/diagnostics/SlowQueryService';
import type { SchemaDiffService } from '../db/diff/SchemaDiffService';
import type { DataExportService } from '../db/export/DataExportService';
import { ensureSelectLimit } from '../db/queryGuard';
import { quoteIdentifier } from '../db/sqlIdentifiers';
import { withTimeout } from '../db/withTimeout';
import { McpToolError, toErrorPayload } from './errors';
import { isReadOnlyStatement } from './readOnlyGuard';
import {
  AT_DATABASE_PLUGIN_DISPLAY_NAME,
  AT_DATABASE_PLUGIN_ID,
  AT_DATABASE_TOOL_CATALOG
} from './toolCatalog';

const BRIDGE_HEARTBEAT_INTERVAL_MS = 30_000;
const BRIDGE_HEADERS_TIMEOUT_MS = 10_000;
const BRIDGE_REQUEST_TIMEOUT_MS = 30_000;
/**
 * Bridge-level behavior constants. Deliberately independent from the user
 * settings (`atDatabase.queryTimeoutMs` / `atDatabase.maxRows`): the Bridge
 * contract must stay predictable for agents regardless of local preferences.
 */
const MCP_TOOL_TIMEOUT_MS = 30_000;
const MCP_TEST_CONNECTION_TIMEOUT_MS = 10_000;
const MCP_DEFAULT_ROW_LIMIT = 100;
const MCP_MAX_ROW_LIMIT = 10_000;
const MCP_DEFAULT_SAMPLE_LIMIT = 10;
const MCP_MAX_SAMPLE_LIMIT = 100;
const MCP_DEFAULT_SLOWLOG_COUNT = 100;
const MCP_MAX_SLOWLOG_COUNT = 128;
/** Export payloads above this size are truncated to keep responses bounded. */
const MCP_EXPORT_MAX_CHARS = 512 * 1024;

const TIMEOUT_MESSAGE_PREFIX = 'Tool ';

export interface BridgeServices {
  connectionManager: ConnectionManager;
  connectionService: ConnectionService;
  createDbClient: typeof createDbClient;
  redisClient: RedisClient;
  slowQueryService: SlowQueryService;
  schemaDiffService: SchemaDiffService;
  dataExportService: DataExportService;
  isWriteAllowed: () => boolean;
}

export interface BridgeServerOptions {
  services: BridgeServices;
  home?: string;
  hostApp: HostApp;
  pluginVersion?: string;
}

export interface BridgeHandlerDependencies {
  services: BridgeServices;
  token: string;
  bridgeId: string;
  hostApp: HostApp;
  pluginVersion: string;
}

export interface BridgeRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body?: string;
}

export interface BridgeResponse {
  status: number;
  body: unknown;
}

async function requireConnection(
  services: BridgeServices,
  connId: string
): Promise<ConnectionConfig> {
  const connection = await services.connectionManager.getConnection(connId);
  if (connection) {
    return connection;
  }
  const all = await services.connectionManager.listConnections();
  const listing = all.map((c) => `${c.id} (${c.label}, ${c.driver})`).join('; ') || '(none configured)';
  throw new McpToolError(
    'CONNECTION_NOT_FOUND',
    `Connection not found: ${connId}`,
    `Available connections: ${listing}. Call db_list_connections for details.`
  );
}

function requireSqlDriver(
  connection: ConnectionConfig,
  tool: string
): Exclude<ConnectionConfig['driver'], 'redis'> {
  if (connection.driver === 'redis') {
    throw new McpToolError(
      'UNSUPPORTED_DRIVER',
      `${tool} only supports SQL connections.`,
      `Connection ${connection.id} (${connection.label}) is a Redis connection.`
    );
  }
  return connection.driver;
}

function clampNumber(raw: unknown, fallback: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) {
    return fallback;
  }
  return Math.min(Math.floor(n), max);
}

function clampLimit(raw: unknown): number {
  return clampNumber(raw, MCP_DEFAULT_ROW_LIMIT, MCP_MAX_ROW_LIMIT);
}

function clampSampleLimit(raw: unknown): number {
  return clampNumber(raw, MCP_DEFAULT_SAMPLE_LIMIT, MCP_MAX_SAMPLE_LIMIT);
}

function clampSlowlogCount(raw: unknown): number {
  return clampNumber(raw, MCP_DEFAULT_SLOWLOG_COUNT, MCP_MAX_SLOWLOG_COUNT);
}

function redisDbOverride(args: Record<string, unknown>): { database: string } | undefined {
  const raw = args.database;
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 0) {
    throw new McpToolError(
      'INVALID_ARGUMENT',
      `Invalid Redis database index: ${String(raw)}`,
      'Pass a non-negative integer, e.g. 0.'
    );
  }
  return { database: String(index) };
}

export function createBridgeRequestHandler(
  dependencies: BridgeHandlerDependencies
): (req: BridgeRequest) => Promise<BridgeResponse> {
  return async (req: BridgeRequest): Promise<BridgeResponse> => {
    const authHeader = (req.headers[AT_SERIES_TOKEN_HEADER.toLowerCase()] ||
      req.headers[AT_SERIES_TOKEN_HEADER]) as string | undefined;

    if (!authHeader || !timingSafeEqualToken(authHeader, dependencies.token)) {
      return {
        status: 401,
        body: { error: { message: 'Unauthorized' } }
      };
    }

    if ((req.method === 'GET' || req.method === 'POST') && req.path === '/health') {
      const connectedIds = new Set(
        typeof dependencies.services.connectionService?.getConnectedConnectionIds === 'function'
          ? dependencies.services.connectionService.getConnectedConnectionIds()
          : []
      );
      let targets: BridgeTargetSummary[] = [];
      try {
        const connections = await dependencies.services.connectionManager.listConnections();
        targets = connections.map((c) => ({
          id: c.id,
          name: c.label || c.id,
          kind: c.driver,
          state: connectedIds.has(c.id) ? ('connected' as const) : ('configured' as const),
          endpoint: `${c.host}:${c.port}`,
          ...(c.database ? { meta: { database: c.database } } : {})
        }));
      } catch {
        targets = [];
      }

      return {
        status: 200,
        body: {
          ok: true,
          protocolVersion: AT_SERIES_PROTOCOL_VERSION,
          bridgeId: dependencies.bridgeId,
          pluginId: AT_DATABASE_PLUGIN_ID,
          pluginDisplayName: AT_DATABASE_PLUGIN_DISPLAY_NAME,
          pluginVersion: dependencies.pluginVersion,
          hostApp: dependencies.hostApp,
          pid: process.pid,
          updatedAt: Date.now(),
          connectedTargets: connectedIds.size,
          toolCount: AT_DATABASE_TOOL_CATALOG.length,
          targets
        }
      };
    }

    if (req.method === 'GET' && req.path === '/tools') {
      return {
        status: 200,
        body: {
          protocolVersion: AT_SERIES_PROTOCOL_VERSION,
          tools: AT_DATABASE_TOOL_CATALOG
        }
      };
    }

    if (req.method === 'POST' && req.path === '/invoke') {
      let raw: any = {};
      try {
        raw = JSON.parse(req.body || '{}');
      } catch {
        return {
          status: 400,
          body: { error: { message: 'Invalid JSON payload' } }
        };
      }

      const name = typeof raw.name === 'string' ? raw.name : typeof raw.tool === 'string' ? raw.tool : undefined;
      const args = typeof raw.arguments === 'object' && raw.arguments !== null && !Array.isArray(raw.arguments)
        ? raw.arguments
        : typeof raw.args === 'object' && raw.args !== null && !Array.isArray(raw.args)
        ? raw.args
        : {};

      if (!name) {
        return {
          status: 400,
          body: { error: { message: 'Expected { name: string, arguments: object } or { tool: string, args: object }.' } }
        };
      }

      try {
        const result = await withTimeout(
          executeTool(dependencies.services, name, args),
          MCP_TOOL_TIMEOUT_MS,
          `${TIMEOUT_MESSAGE_PREFIX}'${name}' timed out after ${MCP_TOOL_TIMEOUT_MS / 1000}s`
        );
        return {
          status: 200,
          body: {
            ok: true,
            name,
            result
          }
        };
      } catch (err) {
        const normalized =
          err instanceof Error &&
          !(err instanceof McpToolError) &&
          err.message.startsWith(TIMEOUT_MESSAGE_PREFIX) &&
          err.message.includes('timed out')
            ? new McpToolError(
                'TIMEOUT',
                err.message,
                'The query may keep running server-side; narrow it or add a LIMIT clause. Use db_get_slow_queries to find and kill it.'
              )
            : err;
        return {
          status: 200,
          body: {
            ok: false,
            name,
            error: toErrorPayload(normalized)
          }
        };
      }
    }

    return {
      status: 404,
      body: { error: { message: 'Not found' } }
    };
  };
}

async function runGuardedQuery(
  services: BridgeServices,
  connection: ConnectionConfig,
  args: Record<string, unknown>,
  toolName: string
): Promise<unknown> {
  const driver = requireSqlDriver(connection, toolName);
  const database = typeof args.database === 'string' && args.database ? args.database : undefined;
  const sql = String(args.sql ?? '');
  const limit = clampLimit(args.limit);
  // ensureSelectLimit is idempotent, so the second pass inside the client
  // will not stack another wrapper on top of this one.
  const guardedSql = ensureSelectLimit(sql, limit);
  const client = services.createDbClient(driver);
  const queryResult = await services.connectionService.withSql(
    connection.id,
    (opt) => client.executeQuery(opt, guardedSql),
    database ? { database } : undefined
  );
  if (Array.isArray(queryResult.rows) && queryResult.rows.length > limit) {
    return { ...queryResult, rows: queryResult.rows.slice(0, limit), truncated: true };
  }
  return queryResult;
}

async function executeTool(
  services: BridgeServices,
  tool: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const {
    connectionManager,
    connectionService,
    createDbClient,
    redisClient,
    slowQueryService,
    schemaDiffService,
    dataExportService
  } = services;

  switch (tool) {
    case 'db_list_connections': {
      const connections = await connectionManager.listConnections();
      return connections.map((c) => ({
        id: c.id,
        label: c.label,
        driver: c.driver,
        host: c.host,
        port: c.port,
        database: c.database
      }));
    }

    case 'db_list_databases': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const driver = requireSqlDriver(connection, 'db_list_databases');
      const client = createDbClient(driver);
      return await connectionService.withSql(connection.id, (opt) => client.listDatabases(opt));
    }

    case 'db_list_tables': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const driver = requireSqlDriver(connection, 'db_list_tables');
      const database = String(args.database ?? '');
      const client = createDbClient(driver);
      return await connectionService.withSql(
        connection.id,
        (opt) => client.listTables(opt, database),
        database ? { database } : undefined
      );
    }

    case 'db_get_table_structure': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const driver = requireSqlDriver(connection, 'db_get_table_structure');
      const database = String(args.database ?? '');
      const table = String(args.table ?? '');
      const client = createDbClient(driver);
      return await connectionService.withSql(
        connection.id,
        (opt) => client.getTableStructure(opt, database, table),
        database ? { database } : undefined
      );
    }

    case 'db_query': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const sql = String(args.sql ?? '');
      if (!isReadOnlyStatement(sql)) {
        throw new McpToolError(
          'READ_ONLY_REJECTED',
          'db_query only accepts SELECT / WITH / EXPLAIN / SHOW statements.',
          'Use db_execute_query for write statements (requires atDatabase.mcp.allowWrite = true).'
        );
      }
      return await runGuardedQuery(services, connection, args, 'db_query');
    }

    case 'db_execute_query': {
      if (!services.isWriteAllowed()) {
        throw new McpToolError(
          'READ_ONLY_REJECTED',
          'Write queries are disabled by default.',
          'Set "atDatabase.mcp.allowWrite": true in VS Code settings, or use db_query for read-only statements.'
        );
      }
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      return await runGuardedQuery(services, connection, args, 'db_execute_query');
    }

    case 'db_sample_rows': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const driver = requireSqlDriver(connection, 'db_sample_rows');
      const database = String(args.database ?? '');
      const table = String(args.table ?? '');
      if (!table) {
        throw new McpToolError('INVALID_ARGUMENT', 'table is required.');
      }
      const limit = clampSampleLimit(args.limit);
      const quoted = quoteIdentifier(driver, table);
      const client = createDbClient(driver);
      return await connectionService.withSql(
        connection.id,
        (opt) => client.executeQuery(opt, `SELECT * FROM ${quoted} LIMIT ${limit}`),
        database ? { database } : undefined
      );
    }

    case 'db_explain_query': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const driver = requireSqlDriver(connection, 'db_explain_query');
      const database = typeof args.database === 'string' && args.database ? args.database : undefined;
      const sql = String(args.sql ?? '');
      if (!isReadOnlyStatement(sql)) {
        throw new McpToolError(
          'READ_ONLY_REJECTED',
          'db_explain_query only accepts read-only statements (SELECT / WITH).',
          'EXPLAIN ANALYZE actually executes the statement, so write statements are never allowed here.'
        );
      }
      const analyze = args.analyze === true;
      const explainSql =
        driver === 'postgresql' && analyze ? `EXPLAIN (ANALYZE, BUFFERS) ${sql}` : `EXPLAIN ${sql}`;
      const client = createDbClient(driver);
      const result = await connectionService.withSql(
        connection.id,
        (opt) => client.executeQuery(opt, explainSql),
        database ? { database } : undefined
      );
      return {
        plan: result.rows,
        ...(driver === 'mysql' && analyze ? { analyzeIgnored: true } : {})
      };
    }

    case 'db_test_connection': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const startedAt = Date.now();
      await withTimeout(
        connection.driver === 'redis'
          ? connectionService.withRedis(connection.id, (opt) => redisClient.testConnection(opt))
          : connectionService.withSql(connection.id, (opt) =>
              createDbClient(connection.driver as Exclude<ConnectionConfig['driver'], 'redis'>).testConnection(opt)
            ),
        MCP_TEST_CONNECTION_TIMEOUT_MS,
        `${TIMEOUT_MESSAGE_PREFIX}'db_test_connection' timed out after ${MCP_TEST_CONNECTION_TIMEOUT_MS / 1000}s`
      );
      return { ok: true, driver: connection.driver, latencyMs: Date.now() - startedAt };
    }

    case 'db_export_table': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      const driver = requireSqlDriver(connection, 'db_export_table');
      const database = String(args.database ?? connection.database ?? '');
      const table = String(args.table ?? '');
      if (!table) {
        throw new McpToolError('INVALID_ARGUMENT', 'table is required.');
      }
      const format = args.format === 'sql' ? 'sql' : 'csv';
      const content =
        format === 'csv'
          ? await dataExportService.exportTableToCsv(connection.id, driver, database, table)
          : await dataExportService.exportTableToSqlDump(connection.id, driver, database, table, {
              includeDdl: args.includeDdl !== false,
              includeData: args.includeData !== false
            });
      const truncated = content.length > MCP_EXPORT_MAX_CHARS;
      return {
        format,
        truncated,
        content: truncated ? content.slice(0, MCP_EXPORT_MAX_CHARS) : content
      };
    }

    case 'db_redis_scan': {
      const connId = String(args.connectionId ?? '');
      const pattern = String(args.pattern ?? '*');
      const cursor = String(args.cursor ?? '0');
      return await connectionService.withRedis(
        connId,
        (opt) => redisClient.scanKeys(opt, pattern, cursor),
        redisDbOverride(args)
      );
    }

    case 'db_redis_get': {
      const connId = String(args.connectionId ?? '');
      const key = String(args.key ?? '');
      return await connectionService.withRedis(
        connId,
        (opt) => redisClient.getKey(opt, key),
        redisDbOverride(args)
      );
    }

    case 'db_redis_set': {
      const connId = String(args.connectionId ?? '');
      const key = String(args.key ?? '');
      const value = args.value as string | Record<string, string>;
      const type = args.type as 'string' | 'hash';
      await connectionService.withRedis(
        connId,
        (opt) => redisClient.setKey(opt, key, value, type),
        redisDbOverride(args)
      );
      return { success: true };
    }

    case 'db_redis_delete': {
      const connId = String(args.connectionId ?? '');
      const key = String(args.key ?? '');
      if (!key) {
        throw new McpToolError('INVALID_ARGUMENT', 'key is required.');
      }
      // Uses the pooled session directly for the DEL count; RedisClient's
      // deleteKey does not report how many keys were removed.
      const deleted = await connectionService.withRedis(
        connId,
        async (opt) => {
          if (opt.redis) {
            return await opt.redis.del(key);
          }
          await redisClient.deleteKey(opt, key);
          return 1;
        },
        redisDbOverride(args)
      );
      return { deleted };
    }

    case 'db_redis_expire': {
      const connId = String(args.connectionId ?? '');
      const key = String(args.key ?? '');
      if (!key) {
        throw new McpToolError('INVALID_ARGUMENT', 'key is required.');
      }
      const seconds = Number(args.seconds);
      if (!Number.isInteger(seconds) || seconds < 1) {
        throw new McpToolError('INVALID_ARGUMENT', 'seconds must be a positive integer.');
      }
      // Uses the pooled session directly to observe EXPIRE's 0/1 reply;
      // RedisClient's setTtl swallows it.
      const applied = await connectionService.withRedis(
        connId,
        async (opt) => {
          if (opt.redis) {
            return (await opt.redis.expire(key, seconds)) === 1;
          }
          await redisClient.setTtl(opt, key, seconds);
          return true;
        },
        redisDbOverride(args)
      );
      return { applied };
    }

    case 'db_redis_xadd': {
      const connId = String(args.connectionId ?? '');
      const key = String(args.key ?? '');
      const fields = (args.fields as Record<string, string>) ?? {};
      const entryId = args.entryId ? String(args.entryId) : '*';
      const trim =
        typeof args.maxlen === 'number'
          ? { maxlen: args.maxlen, approximate: Boolean(args.approximate) }
          : undefined;
      const entryResult = await connectionService.withRedis(
        connId,
        (opt) => redisClient.xadd(opt, key, fields, entryId, trim),
        redisDbOverride(args)
      );
      return { id: entryResult };
    }

    case 'db_redis_publish': {
      const connId = String(args.connectionId ?? '');
      const channel = String(args.channel ?? '');
      const msg = String(args.message ?? '');
      const receivers = await connectionService.withRedis(
        connId,
        (opt) => redisClient.publish(opt, channel, msg),
        redisDbOverride(args)
      );
      return { receivers };
    }

    case 'db_get_slow_queries': {
      const connection = await requireConnection(services, String(args.connectionId ?? ''));
      if (connection.driver === 'redis') {
        const count = clampSlowlogCount(args.count);
        return await connectionService.withRedis(connection.id, async (opt) => ({
          driver: 'redis',
          slowLogs: await redisClient.getSlowLogs(opt, count),
          clients: await redisClient.getClientList(opt)
        }));
      }
      return await slowQueryService.getDiagnostics(connection.id, connection.driver);
    }

    case 'db_compare_schemas': {
      const srcConnId = String(args.sourceConnectionId ?? '');
      const srcDb = String(args.sourceDatabase ?? '');
      const tgtConnId = String(args.targetConnectionId ?? '');
      const tgtDb = String(args.targetDatabase ?? '');
      const connection = await requireConnection(services, srcConnId);
      const driver = requireSqlDriver(connection, 'db_compare_schemas');
      return await schemaDiffService.compareSchemas(srcConnId, srcDb, tgtConnId, tgtDb, driver);
    }

    default:
      throw new McpToolError('UNKNOWN_TOOL', `Unknown tool: ${tool}`, 'Call GET /tools for the catalog.');
  }
}

export class BridgeServer {
  private server: Server | undefined;
  private token = '';
  private port: number | undefined;
  private publisher: FsBridgePublisher | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private readonly bridgeId = randomUUID();
  private readonly services: BridgeServices;
  private readonly home: string;
  private readonly hostApp: HostApp;
  private readonly pluginVersion: string;

  constructor(options: BridgeServerOptions) {
    this.services = options.services;
    this.home = options.home ?? homedir();
    this.hostApp = options.hostApp;
    this.pluginVersion = options.pluginVersion ?? '0.0.0';
  }

  async start(): Promise<void> {
    if (this.server) {
      return;
    }
    this.token = createBridgeToken();
    const handler = createBridgeRequestHandler({
      services: this.services,
      token: this.token,
      bridgeId: this.bridgeId,
      hostApp: this.hostApp,
      pluginVersion: this.pluginVersion
    });

    this.server = createServer((req, res) => {
      this.dispatchNodeRequest(handler, req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
        }
      });
    });

    this.server.headersTimeout = BRIDGE_HEADERS_TIMEOUT_MS;
    this.server.requestTimeout = BRIDGE_REQUEST_TIMEOUT_MS;

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, BRIDGE_HOST, () => resolve());
    });

    const addr = this.server.address();
    if (typeof addr !== 'object' || addr === null) {
      throw new Error('Server address failed to resolve');
    }
    this.port = addr.port;

    this.publisher = new FsBridgePublisher({
      bridgeId: this.bridgeId,
      hostApp: this.hostApp,
      home: this.home
    });

    const initialConnected =
      typeof this.services.connectionService?.getConnectedConnectionIds === 'function'
        ? this.services.connectionService.getConnectedConnectionIds().length
        : 0;

    await this.publisher.publish({
      protocolVersion: AT_SERIES_PROTOCOL_VERSION,
      bridgeId: this.bridgeId,
      pluginId: AT_DATABASE_PLUGIN_ID,
      pluginDisplayName: AT_DATABASE_PLUGIN_DISPLAY_NAME,
      pluginVersion: this.pluginVersion,
      hostApp: this.hostApp,
      port: this.port,
      token: this.token,
      pid: process.pid,
      updatedAt: Date.now(),
      tools: AT_DATABASE_TOOL_CATALOG,
      capabilities: { connectedTargets: initialConnected }
    });

    this.heartbeatTimer = setInterval(() => {
      const connectedTargets =
        typeof this.services.connectionService?.getConnectedConnectionIds === 'function'
          ? this.services.connectionService.getConnectedConnectionIds().length
          : 0;
      this.publisher?.heartbeat({ capabilities: { connectedTargets } }).catch(() => {});
    }, BRIDGE_HEARTBEAT_INTERVAL_MS);
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (this.publisher) {
      await this.publisher.unpublish().catch(() => {});
      this.publisher = undefined;
    }
    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
      });
      this.server = undefined;
    }
  }

  private async dispatchNodeRequest(
    handler: (req: BridgeRequest) => Promise<BridgeResponse>,
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${BRIDGE_HOST}`);
    const body = await this.readBody(req);
    const response = await handler({
      method: req.method ?? 'GET',
      path: url.pathname,
      headers: req.headers,
      body
    });

    res.writeHead(response.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response.body));
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > BRIDGE_MAX_BODY_BYTES) {
        throw new Error('Request payload too large');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
