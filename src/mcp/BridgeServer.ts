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
  type HostApp
} from '@at-series/mcp-hub';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionService } from '../db/ConnectionService';
import type { createDbClient, SupportedDriver } from '../db/DbClient';
import type { RedisClient } from '../db/RedisClient';
import type { SlowQueryService } from '../db/diagnostics/SlowQueryService';
import type { SchemaDiffService } from '../db/diff/SchemaDiffService';
import { ensureSelectLimit } from '../db/queryGuard';
import { withTimeout } from '../db/withTimeout';
import {
  AT_DATABASE_PLUGIN_DISPLAY_NAME,
  AT_DATABASE_PLUGIN_ID,
  AT_DATABASE_TOOL_CATALOG
} from './toolCatalog';

const BRIDGE_HEARTBEAT_INTERVAL_MS = 30_000;
const BRIDGE_HEADERS_TIMEOUT_MS = 10_000;
const BRIDGE_REQUEST_TIMEOUT_MS = 30_000;
const TOOL_EXECUTION_TIMEOUT_MS = 30_000;
const DEFAULT_QUERY_ROW_LIMIT = 100;
const MAX_QUERY_ROW_LIMIT = 1000;

export interface BridgeServices {
  connectionManager: ConnectionManager;
  connectionService: ConnectionService;
  createDbClient: typeof createDbClient;
  redisClient: RedisClient;
  slowQueryService: SlowQueryService;
  schemaDiffService: SchemaDiffService;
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
          connectedTargets: 0,
          toolCount: AT_DATABASE_TOOL_CATALOG.length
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
          TOOL_EXECUTION_TIMEOUT_MS,
          `Tool '${name}' timed out after 30s`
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
        return {
          status: 200,
          body: {
            ok: false,
            name,
            error: {
              message: err instanceof Error ? err.message : String(err)
            }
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
    schemaDiffService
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
      const connId = String(args.connectionId ?? '');
      const connection = await connectionManager.getConnection(connId);
      if (!connection) throw new Error(`Connection not found: ${connId}`);
      const client = createDbClient(connection.driver as SupportedDriver);
      return await connectionService.withSql(connection.id, (opt) => client.listDatabases(opt));
    }

    case 'db_list_tables': {
      const connId = String(args.connectionId ?? '');
      const database = String(args.database ?? '');
      const connection = await connectionManager.getConnection(connId);
      if (!connection) throw new Error(`Connection not found: ${connId}`);
      const client = createDbClient(connection.driver as SupportedDriver);
      return await connectionService.withSql(
        connection.id,
        (opt) => client.listTables(opt, database),
        database ? { database } : undefined
      );
    }

    case 'db_get_table_structure': {
      const connId = String(args.connectionId ?? '');
      const database = String(args.database ?? '');
      const table = String(args.table ?? '');
      const connection = await connectionManager.getConnection(connId);
      if (!connection) throw new Error(`Connection not found: ${connId}`);
      const client = createDbClient(connection.driver as SupportedDriver);
      return await connectionService.withSql(
        connection.id,
        (opt) => client.getTableStructure(opt, database, table),
        database ? { database } : undefined
      );
    }

    case 'db_execute_query': {
      const connId = String(args.connectionId ?? '');
      const database = typeof args.database === 'string' && args.database ? args.database : undefined;
      const sql = String(args.sql ?? '');
      const requestedLimit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.floor(args.limit)
          : DEFAULT_QUERY_ROW_LIMIT;
      const limit = Math.min(Math.max(requestedLimit, 1), MAX_QUERY_ROW_LIMIT);
      const guardedSql = ensureSelectLimit(sql, limit);
      const connection = await connectionManager.getConnection(connId);
      if (!connection) throw new Error(`Connection not found: ${connId}`);
      const client = createDbClient(connection.driver as SupportedDriver);
      const queryResult = await connectionService.withSql(
        connection.id,
        (opt) => client.executeQuery(opt, guardedSql),
        database ? { database } : undefined
      );
      if (Array.isArray(queryResult.rows) && queryResult.rows.length > limit) {
        return { ...queryResult, rows: queryResult.rows.slice(0, limit), truncated: true };
      }
      return queryResult;
    }

    case 'db_redis_scan': {
      const connId = String(args.connectionId ?? '');
      const pattern = String(args.pattern ?? '*');
      const cursor = String(args.cursor ?? '0');
      return await connectionService.withRedis(connId, (opt) => redisClient.scanKeys(opt, pattern, cursor));
    }

    case 'db_redis_get': {
      const connId = String(args.connectionId ?? '');
      const key = String(args.key ?? '');
      return await connectionService.withRedis(connId, (opt) => redisClient.getKey(opt, key));
    }

    case 'db_redis_set': {
      const connId = String(args.connectionId ?? '');
      const key = String(args.key ?? '');
      const value = args.value as string | Record<string, string>;
      const type = args.type as 'string' | 'hash';
      await connectionService.withRedis(connId, (opt) => redisClient.setKey(opt, key, value, type));
      return { success: true };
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
      const entryResult = await connectionService.withRedis(connId, (opt) =>
        redisClient.xadd(opt, key, fields, entryId, trim)
      );
      return { id: entryResult };
    }

    case 'db_redis_publish': {
      const connId = String(args.connectionId ?? '');
      const channel = String(args.channel ?? '');
      const msg = String(args.message ?? '');
      const receivers = await connectionService.withRedis(connId, (opt) => redisClient.publish(opt, channel, msg));
      return { receivers };
    }

    case 'db_get_slow_queries': {
      const connId = String(args.connectionId ?? '');
      const connection = await connectionManager.getConnection(connId);
      if (!connection) throw new Error(`Connection not found: ${connId}`);
      return await slowQueryService.getDiagnostics(connId, connection.driver as 'postgresql' | 'mysql');
    }

    case 'db_compare_schemas': {
      const srcConnId = String(args.sourceConnectionId ?? '');
      const srcDb = String(args.sourceDatabase ?? '');
      const tgtConnId = String(args.targetConnectionId ?? '');
      const tgtDb = String(args.targetDatabase ?? '');
      const connection = await connectionManager.getConnection(srcConnId);
      if (!connection) throw new Error(`Connection not found: ${srcConnId}`);
      return await schemaDiffService.compareSchemas(
        srcConnId,
        srcDb,
        tgtConnId,
        tgtDb,
        connection.driver as 'postgresql' | 'mysql'
      );
    }

    default:
      throw new Error(`Unknown tool: ${tool}`);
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
      tools: AT_DATABASE_TOOL_CATALOG
    });

    this.heartbeatTimer = setInterval(() => {
      this.publisher?.heartbeat().catch(() => {});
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
