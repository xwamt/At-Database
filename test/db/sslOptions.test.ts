import { describe, expect, it } from 'vitest';
import { resolveSslOptions } from '../../src/db/sslOptions';

describe('resolveSslOptions', () => {
  it('returns undefined when ssl is off', () => {
    expect(resolveSslOptions({ ssl: false, sslAllowInvalidCert: true })).toBeUndefined();
  });

  it('verifies the server certificate by default', () => {
    expect(resolveSslOptions({ ssl: true, sslAllowInvalidCert: false })).toEqual({
      rejectUnauthorized: true
    });
  });

  it('treats a missing opt-out as verify', () => {
    expect(resolveSslOptions({ ssl: true })).toEqual({ rejectUnauthorized: true });
  });

  it('skips verification only when explicitly allowed', () => {
    expect(resolveSslOptions({ ssl: true, sslAllowInvalidCert: true })).toEqual({
      rejectUnauthorized: false
    });
  });
});
