import { describe, expect, it, vi } from 'vitest';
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

  it('invokes onTimeout when the timeout fires', async () => {
    const onTimeout = vi.fn();
    const never = new Promise<void>(() => undefined);

    await expect(withTimeout(never, 20, 'timed out', onTimeout)).rejects.toThrow('timed out');

    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('does not invoke onTimeout when the promise resolves in time', async () => {
    const onTimeout = vi.fn();

    await expect(withTimeout(Promise.resolve('ok'), 1000, 'timed out', onTimeout)).resolves.toBe(
      'ok'
    );

    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('does not invoke onTimeout when the promise rejects in time', async () => {
    const onTimeout = vi.fn();

    await expect(
      withTimeout(Promise.reject(new Error('query failed')), 1000, 'timed out', onTimeout)
    ).rejects.toThrow('query failed');

    expect(onTimeout).not.toHaveBeenCalled();
  });
});
