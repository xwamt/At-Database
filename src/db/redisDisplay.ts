import { REDIS_VALUE_MAX_BYTES } from './RedisClient';

export type RedisStringDisplay = 'text' | 'base64';

export interface NormalizedRedisString {
  value: string;
  display: RedisStringDisplay;
  byteLength: number;
  truncated: boolean;
}

export function isBinaryBuffer(buf: Buffer): boolean {
  if (buf.length === 0) {
    return false;
  }

  let nonPrintable = 0;
  for (let index = 0; index < buf.length; index += 1) {
    const byte = buf[index];
    if (byte === 9 || byte === 10 || byte === 13) {
      continue;
    }
    if (byte < 32 || byte === 127) {
      nonPrintable += 1;
    }
  }

  return nonPrintable / buf.length > 0.03;
}

export function normalizeRedisString(raw: string | Buffer | null): NormalizedRedisString {
  const source = raw == null ? Buffer.alloc(0) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
  const truncated = source.length > REDIS_VALUE_MAX_BYTES;
  const slice = truncated ? source.subarray(0, REDIS_VALUE_MAX_BYTES) : source;

  if (isBinaryBuffer(slice)) {
    return {
      value: slice.toString('base64'),
      display: 'base64',
      byteLength: source.length,
      truncated
    };
  }

  return {
    value: slice.toString('utf8'),
    display: 'text',
    byteLength: source.length,
    truncated
  };
}
