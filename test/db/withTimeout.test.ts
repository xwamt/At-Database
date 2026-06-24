import { describe, expect, it } from 'vitest';
import { withTimeout } from '../../src/db/withTimeout';

describe('withTimeout', () => {
  it('rejects when the promise does not settle before the timeout', async () => {
    const never = new Promise<void>(() => undefined);

    await expect(withTimeout(never, 50, 'Query timed out after 30s')).rejects.toThrow(
      'Query timed out after 30s'
    );
  });

  it('resolves when the promise settles before the timeout', async () => {
    const result = await withTimeout(Promise.resolve('ok'), 1000, 'timed out');

    expect(result).toBe('ok');
  });

  it('rejects with the original error when the promise rejects before the timeout', async () => {
    await expect(
      withTimeout(Promise.reject(new Error('query failed')), 1000, 'timed out')
    ).rejects.toThrow('query failed');
  });
});
