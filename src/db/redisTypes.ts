export type RedisValue =
  | { type: 'string'; value: string }
  | { type: 'hash'; value: Record<string, string> }
  | { type: 'list'; value: string[] }
  | { type: 'set'; value: string[] }
  | { type: 'zset'; value: Array<{ member: string; score: number }> }
  | { type: 'stream'; value: Array<{ id: string; fields: Record<string, string> }> };

export type RedisValueType = RedisValue['type'];

export interface RedisKeyDetail {
  key: string;
  type: RedisValueType;
  value: RedisValue['value'];
  ttl: number;
  truncated: boolean;
}

export interface RedisScanResult {
  keys: string[];
  cursor: string;
}
