import Redis from 'ioredis';
import type { DbConnectOptions } from './DbClient';
import { normalizeRedisString } from './redisDisplay';
import type { ResolvedConnectOptions } from './resolveConnect';
import type {
  RedisConnectedClient,
  RedisDatabaseInfo,
  RedisKeyDetail,
  RedisScanResult,
  RedisSlowLogEntry,
  RedisValueType
} from './redisTypes';

export const REDIS_VALUE_MAX_BYTES = 256 * 1024;

export type RedisConnectOptions = DbConnectOptions;

interface RedisSession {
  client: Redis;
  owned: boolean;
}

export function createRedis(options: ResolvedConnectOptions): Redis {
  const { config, password, resolvedHost, resolvedPort, timeoutMs } = options;
  return new Redis({
    host: resolvedHost,
    port: resolvedPort,
    password: password || undefined,
    username: config.username || undefined,
    db: Number(config.database ?? 0),
    connectTimeout: timeoutMs ?? 10_000,
    maxRetriesPerRequest: 0,
    lazyConnect: true,
    ...(config.ssl ? { tls: {} } : {})
  });
}

export class RedisClient {
  async testConnection(options: RedisConnectOptions): Promise<void> {
    const session = await this.connect(options);
    try {
      const pong = await session.client.ping();
      if (pong !== 'PONG') {
        throw new Error(`Unexpected PING response: ${pong}`);
      }
    } finally {
      await this.release(session);
    }
  }

  async listDatabases(options: RedisConnectOptions): Promise<RedisDatabaseInfo[]> {
    const session = await this.connect(options);
    try {
      const keyspaceMap = new Map<number, number>();
      try {
        const info = await session.client.info('keyspace');
        const lines = info.split('\n');
        for (const line of lines) {
          const match = /^db(\d+):keys=(\d+)/.exec(line.trim());
          if (match) {
            const dbIndex = parseInt(match[1], 10);
            const count = parseInt(match[2], 10);
            keyspaceMap.set(dbIndex, count);
          }
        }
      } catch {
        // ignore if INFO keyspace fails
      }

      let totalDatabases = 16;
      try {
        const configResult = await session.client.config('GET', 'databases');
        if (Array.isArray(configResult) && configResult.length >= 2) {
          const parsed = parseInt(String(configResult[1]), 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            totalDatabases = parsed;
          }
        } else if (configResult && typeof configResult === 'object' && 'databases' in configResult) {
          const parsed = parseInt(String((configResult as Record<string, unknown>).databases), 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            totalDatabases = parsed;
          }
        }
      } catch {
        const highestDb = Math.max(-1, ...Array.from(keyspaceMap.keys()));
        totalDatabases = Math.max(16, highestDb + 1);
      }

      const databases: RedisDatabaseInfo[] = [];
      for (let i = 0; i < totalDatabases; i++) {
        databases.push({
          index: i,
          name: `db${i}`,
          keysCount: keyspaceMap.get(i) ?? 0
        });
      }
      return databases;
    } finally {
      await this.release(session);
    }
  }

  async scanAllKeys(
    options: RedisConnectOptions,
    pattern = '*',
    maxKeys = 10000
  ): Promise<string[]> {
    const session = await this.connect(options);
    try {
      const allKeys: string[] = [];
      let cursor = '0';
      do {
        const [nextCursor, keys] = await session.client.scan(cursor, 'MATCH', pattern, 'COUNT', 250);
        allKeys.push(...keys);
        cursor = nextCursor;
        if (allKeys.length >= maxKeys) {
          break;
        }
      } while (cursor !== '0');
      return allKeys;
    } finally {
      await this.release(session);
    }
  }

  async scanKeys(
    options: RedisConnectOptions,
    pattern: string,
    cursor = '0'
  ): Promise<RedisScanResult> {
    const session = await this.connect(options);
    try {
      const [nextCursor, keys] = await session.client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      return { cursor: nextCursor, keys };
    } finally {
      await this.release(session);
    }
  }

  async getKey(options: RedisConnectOptions, key: string): Promise<RedisKeyDetail> {
    const session = await this.connect(options);
    try {
      const type = (await session.client.type(key)) as RedisValueType | 'none';
      if (type === 'none') {
        throw new Error(`Key not found: ${key}`);
      }

      const ttl = await session.client.ttl(key);
      const detail = await this.readKeyValue(session.client, key, type);
      return { key, ...detail, ttl };
    } finally {
      await this.release(session);
    }
  }

  async setKey(
    options: RedisConnectOptions,
    key: string,
    value: string | Record<string, string>,
    type: 'string' | 'hash'
  ): Promise<void> {
    const session = await this.connect(options);
    try {
      if (type === 'string') {
        if (typeof value !== 'string') {
          throw new Error('String value required for string keys');
        }
        await session.client.set(key, value);
        return;
      }

      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('Hash fields required for hash keys');
      }
      const entries = Object.entries(value);
      if (entries.length === 0) {
        return;
      }
      await session.client.hset(key, value);
    } finally {
      await this.release(session);
    }
  }

  async setTtl(options: RedisConnectOptions, key: string, seconds: number): Promise<void> {
    const session = await this.connect(options);
    try {
      await session.client.expire(key, seconds);
    } finally {
      await this.release(session);
    }
  }

  async deleteKey(options: RedisConnectOptions, key: string): Promise<void> {
    const session = await this.connect(options);
    try {
      await session.client.del(key);
    } finally {
      await this.release(session);
    }
  }

  async xadd(
    options: RedisConnectOptions,
    key: string,
    fields: Record<string, string>,
    entryId = '*',
    trim?: { maxlen?: number; approximate?: boolean }
  ): Promise<string> {
    const session = await this.connect(options);
    try {
      const fieldPairs = Object.entries(fields).flat();
      if (fieldPairs.length === 0) {
        throw new Error('At least one field-value pair required for Stream');
      }
      const args: (string | number)[] = [];
      if (trim?.maxlen !== undefined && trim.maxlen > 0) {
        args.push('MAXLEN');
        if (trim.approximate) {
          args.push('~');
        }
        args.push(trim.maxlen);
      }
      args.push(entryId);
      args.push(...fieldPairs);
      const result = await (session.client.xadd as any)(key, ...args);
      return String(result);
    } finally {
      await this.release(session);
    }
  }

  async xrange(
    options: RedisConnectOptions,
    key: string,
    start = '-',
    end = '+',
    count = 100
  ): Promise<Array<{ id: string; fields: Record<string, string> }>> {
    const session = await this.connect(options);
    try {
      const raw = await session.client.xrange(key, start, end, 'COUNT', count);
      const { value } = truncateStream(raw as Array<[string, string[]]>);
      return value;
    } finally {
      await this.release(session);
    }
  }

  async xlen(options: RedisConnectOptions, key: string): Promise<number> {
    const session = await this.connect(options);
    try {
      return await session.client.xlen(key);
    } finally {
      await this.release(session);
    }
  }

  async publish(
    options: RedisConnectOptions,
    channel: string,
    message: string
  ): Promise<number> {
    const session = await this.connect(options);
    try {
      return await session.client.publish(channel, message);
    } finally {
      await this.release(session);
    }
  }

  private async readKeyValue(
    client: Redis,
    key: string,
    type: RedisValueType
  ): Promise<Pick<RedisKeyDetail, 'type' | 'value' | 'truncated' | 'display' | 'byteLength'>> {
    switch (type) {
      case 'string': {
        const raw = await client.getBuffer(key);
        const normalized = normalizeRedisString(raw);
        return {
          type,
          value: normalized.value,
          truncated: normalized.truncated,
          display: normalized.display,
          byteLength: normalized.byteLength
        };
      }
      case 'hash': {
        const raw = await client.hgetall(key);
        const { value, truncated } = truncateHash(raw);
        return { type, value, truncated };
      }
      case 'list': {
        const raw = await client.lrange(key, 0, -1);
        const { value, truncated } = truncateStringArray(raw);
        return { type, value, truncated };
      }
      case 'set': {
        const raw = await client.smembers(key);
        const { value, truncated } = truncateStringArray(raw);
        return { type, value, truncated };
      }
      case 'zset': {
        const raw = await client.zrange(key, 0, -1, 'WITHSCORES');
        const { value, truncated } = truncateZset(raw);
        return { type, value, truncated };
      }
      case 'stream': {
        const raw = await client.xrange(key, '-', '+', 'COUNT', 100);
        const { value, truncated } = truncateStream(raw);
        return { type, value, truncated };
      }
      default:
        throw new Error(`Unsupported Redis type: ${type}`);
    }
  }

  async getSlowLogs(options: RedisConnectOptions, count = 100): Promise<RedisSlowLogEntry[]> {
    const session = await this.connect(options);
    try {
      const rawEntries = (await session.client.call('SLOWLOG', 'GET', String(count))) as unknown[];
      if (!Array.isArray(rawEntries)) {
        return [];
      }

      return rawEntries.map((entry) => {
        if (!Array.isArray(entry)) {
          return {
            id: 0,
            timestamp: Date.now(),
            durationUs: 0,
            command: []
          };
        }

        const id = Number(entry[0] ?? 0);
        const timestamp = Number(entry[1] ?? 0) * 1000;
        const durationUs = Number(entry[2] ?? 0);
        const rawCmd = Array.isArray(entry[3])
          ? entry[3].map((c) => (Buffer.isBuffer(c) ? c.toString('utf8') : String(c ?? '')))
          : [String(entry[3] ?? '')];
        const clientIp = entry[4] ? String(entry[4]) : undefined;
        const clientName = entry[5] ? String(entry[5]) : undefined;

        return {
          id,
          timestamp,
          durationUs,
          command: rawCmd,
          clientIp,
          clientName
        };
      });
    } finally {
      await this.release(session);
    }
  }

  async resetSlowLogs(options: RedisConnectOptions): Promise<void> {
    const session = await this.connect(options);
    try {
      await session.client.call('SLOWLOG', 'RESET');
    } finally {
      await this.release(session);
    }
  }

  async getClientList(options: RedisConnectOptions): Promise<RedisConnectedClient[]> {
    const session = await this.connect(options);
    try {
      const raw = await session.client.client('LIST');
      if (typeof raw !== 'string') {
        return [];
      }

      const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
      return lines.map((line) => {
        const parts = line.split(' ');
        const map = new Map<string, string>();
        for (const p of parts) {
          const idx = p.indexOf('=');
          if (idx > 0) {
            map.set(p.slice(0, idx), p.slice(idx + 1));
          }
        }
        return {
          id: map.get('id') ?? '',
          addr: map.get('addr') ?? '',
          name: map.get('name') ?? '',
          age: parseInt(map.get('age') ?? '0', 10),
          idle: parseInt(map.get('idle') ?? '0', 10),
          flags: map.get('flags') ?? '',
          db: map.get('db') ?? '0',
          cmd: map.get('cmd') ?? ''
        };
      });
    } finally {
      await this.release(session);
    }
  }

  async executeRawCommand(options: RedisConnectOptions, rawCommand: string): Promise<string> {
    const tokens = parseCommandTokens(rawCommand);
    if (tokens.length === 0) {
      return '';
    }

    const command = tokens[0];
    const args = tokens.slice(1);

    const session = await this.connect(options);
    try {
      const result = await session.client.call(command, ...args);
      return formatRedisCliOutput(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `(error) ${msg}`;
    } finally {
      await this.release(session);
    }
  }

  private async connect(options: RedisConnectOptions): Promise<RedisSession> {
    const dbIndex = options.config.database ?? '0';
    if (options.redis && options.pooledDatabase === dbIndex) {
      return { client: options.redis, owned: false };
    }

    const { config, password, timeoutMs = 10_000 } = options;
    const client = new Redis({
      host: config.host,
      port: config.port,
      password: password || undefined,
      username: config.username || undefined,
      db: Number(dbIndex),
      connectTimeout: timeoutMs,
      maxRetriesPerRequest: 0,
      lazyConnect: true,
      ...(config.ssl ? { tls: {} } : {})
    });
    await client.connect();
    return { client, owned: true };
  }

  private async release(session: RedisSession): Promise<void> {
    if (session.owned) {
      session.client.disconnect();
    }
  }
}

export function parseCommandTokens(line: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inDoubleQuote = false;
  let inSingleQuote = false;
  let escaping = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }

    if (char === '\\') {
      escaping = true;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (/\s/.test(char) && !inDoubleQuote && !inSingleQuote) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }

    current += char;
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

export function formatRedisCliOutput(res: unknown, indent = 0): string {
  if (res === null || res === undefined) {
    return '(nil)';
  }

  if (typeof res === 'boolean') {
    return `(integer) ${res ? 1 : 0}`;
  }

  if (typeof res === 'number' || typeof res === 'bigint') {
    return `(integer) ${res}`;
  }

  if (typeof res === 'string') {
    if (res.includes('\n') || res === 'OK' || res === 'PONG') {
      return res;
    }
    return `"${res}"`;
  }

  if (Buffer.isBuffer(res)) {
    return `"${res.toString('utf8')}"`;
  }

  if (Array.isArray(res)) {
    if (res.length === 0) {
      return '(empty array)';
    }

    const lines: string[] = [];
    const prefixPad = ' '.repeat(indent);
    res.forEach((item, index) => {
      const itemFormatted = formatRedisCliOutput(item, indent + 3);
      lines.push(`${prefixPad}${index + 1}) ${itemFormatted}`);
    });
    return lines.join('\n');
  }

  if (typeof res === 'object') {
    const entries = Object.entries(res as Record<string, unknown>);
    if (entries.length === 0) {
      return '(empty map)';
    }
    const lines: string[] = [];
    let count = 1;
    for (const [k, v] of entries) {
      lines.push(`${count++}) "${k}"`);
      lines.push(`${count++}) ${formatRedisCliOutput(v, indent + 3)}`);
    }
    return lines.join('\n');
  }

  return String(res);
}

export function truncateString(raw: string): { value: string; truncated: boolean } {
  const size = Buffer.byteLength(raw, 'utf8');
  if (size <= REDIS_VALUE_MAX_BYTES) {
    return { value: raw, truncated: false };
  }

  let value = '';
  let bytes = 0;
  for (const char of raw) {
    const charBytes = Buffer.byteLength(char, 'utf8');
    if (bytes + charBytes > REDIS_VALUE_MAX_BYTES) {
      break;
    }
    value += char;
    bytes += charBytes;
  }
  return { value, truncated: true };
}

function truncateHash(raw: Record<string, string>): {
  value: Record<string, string>;
  truncated: boolean;
} {
  let truncated = false;
  const value: Record<string, string> = {};
  for (const [field, fieldValue] of Object.entries(raw)) {
    const next = truncateString(fieldValue);
    value[field] = next.value;
    truncated ||= next.truncated;
  }
  return { value, truncated };
}

function truncateStringArray(raw: Array<string | Buffer>): { value: string[]; truncated: boolean } {
  let truncated = false;
  const value = raw.map((item) => {
    const next = normalizeRedisString(item);
    truncated ||= next.truncated;
    return next.display === 'base64' ? `[binary ${next.byteLength} bytes]` : next.value;
  });
  return { value, truncated };
}

function truncateZset(raw: string[]): { value: Array<{ member: string; score: number }>; truncated: boolean } {
  let truncated = false;
  const value: Array<{ member: string; score: number }> = [];
  for (let index = 0; index < raw.length; index += 2) {
    const memberResult = truncateString(raw[index] ?? '');
    truncated ||= memberResult.truncated;
    value.push({
      member: memberResult.value,
      score: Number(raw[index + 1] ?? 0)
    });
  }
  return { value, truncated };
}

function truncateStream(raw: Array<[string, string[]]>): {
  value: Array<{ id: string; fields: Record<string, string> }>;
  truncated: boolean;
} {
  let truncated = false;
  const value = raw.map(([id, fields]) => {
    const record: Record<string, string> = {};
    for (let index = 0; index < fields.length; index += 2) {
      const field = fields[index] ?? '';
      const fieldValue = fields[index + 1] ?? '';
      const next = truncateString(fieldValue);
      record[field] = next.value;
      truncated ||= next.truncated;
    }
    return { id, fields: record };
  });
  return { value, truncated };
}
