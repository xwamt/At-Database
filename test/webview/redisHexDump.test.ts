import { describe, expect, it } from 'vitest';
import { base64ToHexDump } from '../../webview/utils/redisHexDump';

describe('base64ToHexDump', () => {
  it('renders hex rows with ascii preview', () => {
    const base64 = btoa('ABC');
    const rows = base64ToHexDump(base64);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ascii).toBe('ABC');
    expect(rows[0]?.hex).toContain('41');
  });
});
