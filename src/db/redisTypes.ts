export interface RedisStreamEntry {
  id: string;
  fields: Record<string, string>;
}

export interface RedisStreamTrimOptions {
  maxlen?: number;
  approximate?: boolean;
}

export interface RedisPubSubMessage {
  channel: string;
  pattern?: string;
  message: string;
  timestamp: number;
}

export type RedisValue =
  | { type: 'string'; value: string }
  | { type: 'hash'; value: Record<string, string> }
  | { type: 'list'; value: string[] }
  | { type: 'set'; value: string[] }
  | { type: 'zset'; value: Array<{ member: string; score: number }> }
  | { type: 'stream'; value: RedisStreamEntry[] };

export type RedisValueType = RedisValue['type'];

export type RedisStringDisplay = 'text' | 'base64';

export interface RedisKeyDetail {
  key: string;
  type: RedisValueType;
  value: RedisValue['value'];
  ttl: number;
  /** True when a single value (string / hash field / element) exceeded the 256KB byte cap. */
  truncated: boolean;
  /** Present for string values that contain non-text bytes. */
  display?: RedisStringDisplay;
  byteLength?: number;
  /** Total number of elements in the collection; may exceed the number of elements in `value` when paginated. */
  elementCount?: number;
  /**
   * Cursor for the next page of collection elements, or `null` when all
   * elements have been loaded. Hash/set use SCAN cursors, list/zset use a
   * numeric offset, stream uses the last loaded entry id.
   */
  nextCursor?: string | null;
}

/** Pagination request for collection reads in {@link RedisKeyDetail}. */
export interface RedisKeyPageRequest {
  cursor?: string;
  count?: number;
}

export interface RedisScanResult {
  keys: string[];
  cursor: string;
}

export interface RedisDatabaseInfo {
  index: number;
  name: string;
  keysCount: number;
}

export interface RedisSlowLogEntry {
  id: number;
  timestamp: number;
  durationUs: number;
  command: string[];
  clientIp?: string;
  clientName?: string;
}

export interface RedisConnectedClient {
  id: string;
  addr: string;
  name: string;
  age: number;
  idle: number;
  flags: string;
  db: string;
  cmd: string;
}

