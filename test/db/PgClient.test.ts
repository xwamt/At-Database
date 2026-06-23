// Integration tests requiring local PostgreSQL: test/db/PgClient.integration.test.ts (manual)

import { describe, expect, it } from 'vitest';
import { ensureSelectLimit } from '../../src/db/queryGuard';

describe('PgClient query guard integration', () => {
  it('uses ensureSelectLimit for SELECT queries', () => {
    expect(ensureSelectLimit('SELECT 1')).toBe('SELECT 1 LIMIT 1000');
  });
});
