import { describe, expect, it } from 'vitest';
import { isBinaryBuffer, normalizeRedisString } from '../../src/db/redisDisplay';

describe('redisDisplay', () => {
  it('treats printable utf8 as text', () => {
    const result = normalizeRedisString('hello redis');
    expect(result.display).toBe('text');
    expect(result.value).toBe('hello redis');
  });

  it('treats java serialization bytes as base64', () => {
    const bytes = Buffer.from([0xac, 0xed, 0x00, 0x05, 0x73, 0x72, 0x00]);
    const result = normalizeRedisString(bytes);
    expect(result.display).toBe('base64');
    expect(result.byteLength).toBe(bytes.length);
    expect(Buffer.from(result.value, 'base64').subarray(0, 4)).toEqual(bytes.subarray(0, 4));
  });

  it('detects binary buffers', () => {
    expect(isBinaryBuffer(Buffer.from([0x00, 0x01, 0x02]))).toBe(true);
    expect(isBinaryBuffer(Buffer.from('plain text'))).toBe(false);
  });
});
