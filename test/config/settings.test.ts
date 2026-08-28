import { beforeEach, describe, expect, it, vi } from 'vitest';

const configValues = new Map<string, unknown>();

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: (section: string) => ({
      get: <T>(key: string, defaultValue: T): T => {
        const stored = configValues.get(`${section}.${key}`);
        return (stored === undefined ? defaultValue : stored) as T;
      }
    })
  }
}));

import {
  getMaxRows,
  getQueryTimeoutMs,
  isMcpAutoStartEnabled,
  isMcpWriteAllowed
} from '../../src/config/settings';

describe('user settings', () => {
  beforeEach(() => {
    configValues.clear();
  });

  it('returns documented defaults when nothing is configured', () => {
    expect(getQueryTimeoutMs()).toBe(30_000);
    expect(getMaxRows()).toBe(1_000);
    expect(isMcpAutoStartEnabled()).toBe(true);
    expect(isMcpWriteAllowed()).toBe(false);
  });

  it('returns configured values inside the allowed ranges', () => {
    configValues.set('atDatabase.queryTimeoutMs', 5_000);
    configValues.set('atDatabase.maxRows', 250);
    configValues.set('atDatabase.mcp.autoStart', false);
    configValues.set('atDatabase.mcp.allowWrite', true);

    expect(getQueryTimeoutMs()).toBe(5_000);
    expect(getMaxRows()).toBe(250);
    expect(isMcpAutoStartEnabled()).toBe(false);
    expect(isMcpWriteAllowed()).toBe(true);
  });

  it('clamps hand-edited settings.json values back into range', () => {
    configValues.set('atDatabase.queryTimeoutMs', 5);
    expect(getQueryTimeoutMs()).toBe(1_000);
    configValues.set('atDatabase.queryTimeoutMs', 99_999_999);
    expect(getQueryTimeoutMs()).toBe(600_000);

    configValues.set('atDatabase.maxRows', 0);
    expect(getMaxRows()).toBe(1);
    configValues.set('atDatabase.maxRows', 5_000_000);
    expect(getMaxRows()).toBe(100_000);
  });
});
