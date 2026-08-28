import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import type { ChainableCommander } from 'ioredis';
import type { DbConnectOptions } from './DbClient';
import { classifyCliCommand } from './redisCliGuard';
import { normalizeRedisString } from './redisDisplay';
import type { ResolvedConnectOptions } from './resolveConnect';
import type {
  RedisConnectedClient,
  RedisDatabaseInfo,
  RedisKeyDetail,
  RedisKeyPageRequest,
  RedisScanResult,
  RedisSlowLogEntry,
  RedisValueType
} from './redisTypes';

export const REDIS_VALUE_MAX_BYTES = 256 * 1024;
/** Number of collection elements (hash fields, list/set members, zset entries) loaded per key-read page. */
export const REDIS_COLLECTION_PAGE_SIZE = 200;
/** Number of stream entries loaded per key-read page. */
export const REDIS_STREAM_PAGE_SIZE = 100;
/** Maximum number of characters returned by the CLI output formatter. */
export const REDIS_CLI_OUTPUT_MAX_CHARS = 1_000_000;
/** Default cap for scanAllKeys / scanAllKeysWithMeta. */
export const REDIS_SCAN_ALL_MAX_KEYS = 10000;
const REDIS_COMMAND_TIMEOUT_MS = 10_000;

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
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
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

  /**
   * Scans every key matching `pattern`, capped at `maxKeys`.
   *
   * Prefer {@link scanAllKeysWithMeta} in tree providers and other UI callers:
   * it also reports whether the scan stopped early (`truncated`), so partial
   * keyspaces can be surfaced instead of silently shown as complete. This
   * string[] overload only exists for callers that cannot consume the meta
   * shape yet.
   */
  async scanAllKeys(
    options: RedisConnectOptions,
    pattern = '*',
    maxKeys = REDIS_SCAN_ALL_MAX_KEYS
  ): Promise<string[]> {
    const { keys } = await this.scanAllKeysWithMeta(options, pattern, maxKeys);
    return keys;
  }

  /**
   * Like {@link scanAllKeys} but reports whether the result was truncated at
   * `maxKeys`. `keys.length` never exceeds `maxKeys`.
   */
  async scanAllKeysWithMeta(
    options: RedisConnectOptions,
    pattern = '*',
    maxKeys = REDIS_SCAN_ALL_MAX_KEYS
  ): Promise<{ keys: string[]; truncated: boolean }> {
    const session = await this.connect(options);
    try {
      const allKeys: string[] = [];
      let cursor = '0';
      do {
        const [nextCursor, keys] = await session.client.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
        allKeys.push(...keys);
        cursor = nextCursor;
        if (allKeys.length >= maxKeys) {
          break;
        }
      } while (cursor !== '0');

      // Truncated when the scan stopped before the cursor wrapped, or when the
      // final batch pushed past the cap and keys had to be dropped.
      const truncated = cursor !== '0' || allKeys.length > maxKeys;
      if (allKeys.length > maxKeys) {
        allKeys.length = maxKeys;
      }
      return { keys: allKeys, truncated };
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
      const [nextCursor, keys] = await session.client.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      return { cursor: nextCursor, keys };
    } finally {
      await this.release(session);
    }
  }

  async getKey(
    options: RedisConnectOptions,
    key: string,
    page?: RedisKeyPageRequest
  ): Promise<RedisKeyDetail> {
    const session = await this.connect(options);
    try {
      const type = (await session.client.type(key)) as RedisValueType | 'none';
      if (type === 'none') {
        throw new Error(`Key not found: ${key}`);
      }

      const ttl = await session.client.ttl(key);
      const detail = await this.readKeyValue(session.client, key, type, page);
      return { key, ...detail, ttl };
    } finally {
      await this.release(session);
    }
  }

  async setKey(
    options: RedisConnectOptions,
    key: string,
    value: string | Record<string, string>,
    type: 'string' | 'hash',
    delFields: string[] = []
  ): Promise<void> {
    const session = await this.connect(options);
    try {
      if (type === 'string') {
        if (typeof value !== 'string') {
          throw new Error('String value required for string keys');
        }
        await this.setStringKeepTtl(session.client, key, value);
        return;
      }

      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('Hash fields required for hash keys');
      }
      const entries = Object.entries(value);
      if (entries.length === 0 && delFields.length === 0) {
        return;
      }
      // Self-contained MULTI/EXEC: no transaction state is left behind, so it
      // is safe on the shared pooled connection.
      let multi = session.client.multi();
      if (entries.length > 0) {
        multi = multi.hset(key, value);
      }
      if (delFields.length > 0) {
        multi = multi.hdel(key, ...delFields);
      }
      await execMulti(multi);
    } finally {
      await this.release(session);
    }
  }

  /**
   * SET without dropping an existing TTL. Uses `SET ... KEEPTTL` (Redis >= 6.0)
   * and falls back to read-TTL / SET / re-EXPIRE on servers that reject the
   * KEEPTTL option.
   */
  private async setStringKeepTtl(client: Redis, key: string, value: string): Promise<void> {
    try {
      await client.set(key, value, 'KEEPTTL');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/syntax error/i.test(message)) {
        throw err;
      }
      const ttl = await client.ttl(key);
      await client.set(key, value);
      if (ttl > 0) {
        await client.expire(key, ttl);
      }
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

  async persist(options: RedisConnectOptions, key: string): Promise<void> {
    const session = await this.connect(options);
    try {
      await session.client.persist(key);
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

  async listPush(
    options: RedisConnectOptions,
    key: string,
    values: string[],
    head = false
  ): Promise<void> {
    if (values.length === 0) {
      throw new Error('At least one element required for list push');
    }
    const session = await this.connect(options);
    try {
      if (head) {
        await session.client.lpush(key, ...values);
      } else {
        await session.client.rpush(key, ...values);
      }
    } finally {
      await this.release(session);
    }
  }

  async listSet(options: RedisConnectOptions, key: string, index: number, value: string): Promise<void> {
    const session = await this.connect(options);
    try {
      await session.client.lset(key, index, value);
    } finally {
      await this.release(session);
    }
  }

  /**
   * Redis has no delete-by-index command; overwrite the slot with a unique
   * sentinel and LREM that sentinel inside one MULTI/EXEC.
   */
  async listRemoveAt(options: RedisConnectOptions, key: string, index: number): Promise<void> {
    const session = await this.connect(options);
    try {
      const sentinel = `__dbx_deleted__${randomUUID()}`;
      await execMulti(session.client.multi().lset(key, index, sentinel).lrem(key, 1, sentinel));
    } finally {
      await this.release(session);
    }
  }

  async setAdd(options: RedisConnectOptions, key: string, members: string[]): Promise<void> {
    if (members.length === 0) {
      throw new Error('At least one member required for SADD');
    }
    const session = await this.connect(options);
    try {
      await session.client.sadd(key, ...members);
    } finally {
      await this.release(session);
    }
  }

  async setRemove(options: RedisConnectOptions, key: string, members: string[]): Promise<void> {
    if (members.length === 0) {
      throw new Error('At least one member required for SREM');
    }
    const session = await this.connect(options);
    try {
      await session.client.srem(key, ...members);
    } finally {
      await this.release(session);
    }
  }

  /** ZADD upsert: also used to change the score of existing members. */
  async zsetAdd(
    options: RedisConnectOptions,
    key: string,
    entries: Array<{ member: string; score: number }>
  ): Promise<void> {
    if (entries.length === 0) {
      throw new Error('At least one member required for ZADD');
    }
    const session = await this.connect(options);
    try {
      await session.client.zadd(key, ...entries.flatMap((entry) => [entry.score, entry.member]));
    } finally {
      await this.release(session);
    }
  }

  async zsetRemove(options: RedisConnectOptions, key: string, members: string[]): Promise<void> {
    if (members.length === 0) {
      throw new Error('At least one member required for ZREM');
    }
    const session = await this.connect(options);
    try {
      await session.client.zrem(key, ...members);
    } finally {
      await this.release(session);
    }
  }

  async streamDelete(options: RedisConnectOptions, key: string, entryIds: string[]): Promise<void> {
    if (entryIds.length === 0) {
      throw new Error('At least one entry id required for XDEL');
    }
    const session = await this.connect(options);
    try {
      await session.client.xdel(key, ...entryIds);
    } finally {
      await this.release(session);
    }
  }

  async createKey(
    options: RedisConnectOptions,
    key: string,
    keyType: RedisValueType,
    initial: string | string[] | Record<string, string> | Array<{ member: string; score: number }>,
    ttlSeconds?: number
  ): Promise<void> {
    const session = await this.connect(options);
    try {
      const client = session.client;
      if (keyType === 'string') {
        // SET NX makes the existence check atomic for strings.
        const result = await client.set(key, asStringValue(initial), 'NX');
        if (result === null) {
          throw new Error(`Key already exists: ${key}`);
        }
      } else {
        // EXISTS + write is not atomic for the remaining types; acceptable for
        // a local developer tool (worst case an error surfaces on write).
        const exists = await client.exists(key);
        if (exists) {
          throw new Error(`Key already exists: ${key}`);
        }
        switch (keyType) {
          case 'hash': {
            const record = asRecordValue(initial, 'hash');
            await client.hset(key, record);
            break;
          }
          case 'list':
            await client.rpush(key, ...asStringArrayValue(initial, 'list'));
            break;
          case 'set':
            await client.sadd(key, ...asStringArrayValue(initial, 'set'));
            break;
          case 'zset': {
            const entries = asZsetEntriesValue(initial);
            await client.zadd(key, ...entries.flatMap((entry) => [entry.score, entry.member]));
            break;
          }
          case 'stream': {
            const record = asRecordValue(initial, 'stream');
            await (client.xadd as (key: string, ...args: Array<string | number>) => Promise<unknown>)(
              key,
              '*',
              ...Object.entries(record).flat()
            );
            break;
          }
          default:
            throw new Error(`Unsupported Redis type: ${keyType}`);
        }
      }

      if (ttlSeconds !== undefined && ttlSeconds > 0) {
        await client.expire(key, ttlSeconds);
      }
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

  /**
   * Reads one page of a key's value.
   *
   * `truncated` only reports single values exceeding the 256KB byte cap;
   * "more elements exist" is expressed through `nextCursor` / `elementCount`
   * so the UI can distinguish the two.
   */
  private async readKeyValue(
    client: Redis,
    key: string,
    type: RedisValueType,
    page?: RedisKeyPageRequest
  ): Promise<
    Pick<RedisKeyDetail, 'type' | 'value' | 'truncated' | 'display' | 'byteLength' | 'elementCount' | 'nextCursor'>
  > {
    const count = normalizePageCount(page?.count, REDIS_COLLECTION_PAGE_SIZE);
    switch (type) {
      case 'string': {
        // Pagination does not apply to strings; the 256KB cap stays in charge.
        const totalBytes = await client.strlen(key);
        if (totalBytes > REDIS_VALUE_MAX_BYTES) {
          const slice = await client.getrangeBuffer(key, 0, REDIS_VALUE_MAX_BYTES - 1);
          const normalized = normalizeRedisString(slice);
          return {
            type,
            value: normalized.value,
            truncated: true,
            display: normalized.display,
            byteLength: totalBytes,
            nextCursor: null
          };
        }
        const raw = await client.getBuffer(key);
        const normalized = normalizeRedisString(raw);
        return {
          type,
          value: normalized.value,
          truncated: normalized.truncated,
          display: normalized.display,
          byteLength: normalized.byteLength,
          nextCursor: null
        };
      }
      case 'hash': {
        const total = await client.hlen(key);
        const raw: Record<string, string> = {};
        let fieldCount = 0;
        let cursor = page?.cursor ?? '0';
        // HSCAN COUNT is only a hint: keep scanning full batches until this
        // page has at least `count` fields or the cursor wraps. Batches are
        // never cut mid-way because SCAN cursors cannot resume inside a batch.
        do {
          const [nextCursor, entries] = await client.hscan(key, cursor, 'COUNT', count);
          for (let index = 0; index < entries.length; index += 2) {
            const field = entries[index] ?? '';
            // HSCAN may return the same field twice across batches.
            if (!(field in raw)) {
              fieldCount += 1;
            }
            raw[field] = entries[index + 1] ?? '';
          }
          cursor = nextCursor;
        } while (cursor !== '0' && fieldCount < count);
        const { value, truncated } = truncateHash(raw);
        return {
          type,
          value,
          truncated,
          elementCount: total,
          nextCursor: cursor === '0' ? null : cursor
        };
      }
      case 'list': {
        const total = await client.llen(key);
        const start = parsePageOffset(page?.cursor);
        const raw = await client.lrange(key, start, start + count - 1);
        const { value, truncated } = truncateStringArray(raw);
        const nextOffset = start + raw.length;
        return {
          type,
          value,
          truncated,
          elementCount: total,
          nextCursor: raw.length > 0 && nextOffset < total ? String(nextOffset) : null
        };
      }
      case 'set': {
        const total = await client.scard(key);
        const members: string[] = [];
        const seen = new Set<string>();
        let cursor = page?.cursor ?? '0';
        do {
          const [nextCursor, batch] = await client.sscan(key, cursor, 'COUNT', count);
          // SSCAN may return duplicates across batches.
          for (const member of batch) {
            if (!seen.has(member)) {
              seen.add(member);
              members.push(member);
            }
          }
          cursor = nextCursor;
        } while (cursor !== '0' && members.length < count);
        const { value, truncated } = truncateStringArray(members);
        return {
          type,
          value,
          truncated,
          elementCount: total,
          nextCursor: cursor === '0' ? null : cursor
        };
      }
      case 'zset': {
        const total = await client.zcard(key);
        // Offset-based ZRANGE keeps score order (ZSCAN would not).
        const start = parsePageOffset(page?.cursor);
        const raw = await client.zrange(key, start, start + count - 1, 'WITHSCORES');
        const { value, truncated } = truncateZset(raw);
        const nextOffset = start + value.length;
        return {
          type,
          value,
          truncated,
          elementCount: total,
          nextCursor: value.length > 0 && nextOffset < total ? String(nextOffset) : null
        };
      }
      case 'stream': {
        const streamCount = normalizePageCount(page?.count, REDIS_STREAM_PAGE_SIZE);
        const total = await client.xlen(key);
        // Cursor = last loaded entry id; `(` makes the range exclusive (Redis >= 6.2).
        const start = page?.cursor ? `(${page.cursor}` : '-';
        const raw = await client.xrange(key, start, '+', 'COUNT', streamCount);
        const { value, truncated } = truncateStream(raw);
        const lastId = value.length > 0 ? value[value.length - 1].id : undefined;
        return {
          type,
          value,
          truncated,
          elementCount: total,
          nextCursor: raw.length === streamCount && lastId !== undefined ? lastId : null
        };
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

  /**
   * Executes a raw CLI command on the pooled connection.
   *
   * Pool-pollution and blocking commands (`SELECT`, `SUBSCRIBE`, `MULTI`,
   * `MONITOR`, `BLPOP`, ...) are rejected here as defense in depth — even if a
   * caller skips the panel-level classification, they must never reach the
   * shared connection. Dangerous-but-legitimate commands (`FLUSHALL`, ...) are
   * NOT blocked here: `RedisBrowserPanel` shows a modal confirmation before
   * calling this method.
   */
  async executeRawCommand(options: RedisConnectOptions, rawCommand: string): Promise<string> {
    const tokens = parseCommandTokens(rawCommand);
    if (tokens.length === 0) {
      return '';
    }

    const verdict = classifyCliCommand(tokens);
    if (verdict.kind === 'reject') {
      throw new Error(verdict.reason);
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
      commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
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

/** Runs a MULTI queue and surfaces the first per-command error, if any. */
async function execMulti(multi: ChainableCommander): Promise<void> {
  const results = await multi.exec();
  for (const [err] of results ?? []) {
    if (err) {
      throw err;
    }
  }
}

function normalizePageCount(count: number | undefined, fallback: number): number {
  if (count === undefined || !Number.isFinite(count) || count < 1) {
    return fallback;
  }
  return Math.floor(count);
}

/** Parses offset-style cursors (list/zset); invalid values fall back to 0. */
function parsePageOffset(cursor: string | undefined): number {
  const parsed = Number(cursor ?? '0');
  if (!Number.isInteger(parsed) || parsed < 0) {
    return 0;
  }
  return parsed;
}

function asStringValue(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '');
}

function asRecordValue(value: unknown, keyType: string): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Field-value pairs required for ${keyType} keys`);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    throw new Error(`At least one field required for ${keyType} keys`);
  }
  const record: Record<string, string> = {};
  for (const [field, fieldValue] of entries) {
    record[field] = String(fieldValue ?? '');
  }
  return record;
}

function asStringArrayValue(value: unknown, keyType: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`At least one element required for ${keyType} keys`);
  }
  return value.map((entry) => String(entry ?? ''));
}

function asZsetEntriesValue(value: unknown): Array<{ member: string; score: number }> {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('At least one member required for zset keys');
  }
  return value.map((entry) => {
    const item = entry as { member?: unknown; score?: unknown };
    const score = Number(item.score ?? 0);
    if (!Number.isFinite(score)) {
      throw new Error(`Invalid zset score: ${String(item.score)}`);
    }
    return { member: String(item.member ?? ''), score };
  });
}

export function formatRedisCliOutput(res: unknown, indent = 0): string {
  const output = formatRedisCliValue(res, indent);
  if (output.length > REDIS_CLI_OUTPUT_MAX_CHARS) {
    return `${output.slice(0, REDIS_CLI_OUTPUT_MAX_CHARS)}\n... (output truncated: exceeded ${REDIS_CLI_OUTPUT_MAX_CHARS} characters)`;
  }
  return output;
}

function formatRedisCliValue(res: unknown, indent = 0): string {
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
      const itemFormatted = formatRedisCliValue(item, indent + 3);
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
      lines.push(`${count++}) ${formatRedisCliValue(v, indent + 3)}`);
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

// The truncate* helpers only enforce the per-value 256KB byte cap; the number
// of elements per page is controlled by the paginated readers in readKeyValue.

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
