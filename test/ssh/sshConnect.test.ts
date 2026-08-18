import { describe, expect, it, vi } from 'vitest';
import type { ConnectConfig, VerifyCallback } from 'ssh2';
import { HostKeyStore, type HostKeyMemento } from '../../src/ssh/HostKeyStore';
import { buildSshConnectConfig } from '../../src/ssh/sshConnect';
import type { SshConfig } from '../../src/config/schema';

class MemoryMemento implements HostKeyMemento {
  private data = new Map<string, unknown>();

  get<T>(key: string, defaultValue: T): T {
    return (this.data.has(key) ? this.data.get(key) : defaultValue) as T;
  }

  async update(key: string, value: unknown): Promise<void> {
    this.data.set(key, value);
  }
}

const ssh: SshConfig = {
  enabled: true,
  host: 'jump.example.com',
  port: 22,
  username: 'sshuser',
  auth: 'password'
};

const secrets = {
  getSshPassword: async () => 'ssh-pass',
  getSshPassphrase: async () => undefined
};

type HostVerifier = (key: string, verify: VerifyCallback) => boolean;

function runVerifier(config: ConnectConfig, key: string) {
  return new Promise<boolean>((resolve) => {
    const verify: VerifyCallback = (valid) => resolve(valid === true);
    (config.hostVerifier as unknown as HostVerifier)(key, verify);
  });
}

describe('buildSshConnectConfig host verification', () => {
  it('prompts and stores the fingerprint the first time a host is seen', async () => {
    const store = new HostKeyStore(new MemoryMemento());
    const prompts = {
      promptTrust: vi.fn().mockResolvedValue(true),
      promptHostKeyChanged: vi.fn().mockResolvedValue(false)
    };

    const config = await buildSshConnectConfig('c1', ssh, secrets, store, prompts as never);
    await expect(runVerifier(config, 'FINGERPRINT-A')).resolves.toBe(true);

    expect(prompts.promptTrust).toHaveBeenCalledWith('FINGERPRINT-A');
    expect(store.getTrusted('jump.example.com', 22)?.fingerprint).toBe('FINGERPRINT-A');
  });

  it('rejects a changed fingerprint when the user declines', async () => {
    const store = new HostKeyStore(new MemoryMemento());
    await store.trust('jump.example.com', 22, 'FINGERPRINT-A');
    const prompts = {
      promptTrust: vi.fn().mockResolvedValue(true),
      promptHostKeyChanged: vi.fn().mockResolvedValue(false)
    };

    const config = await buildSshConnectConfig('c1', ssh, secrets, store, prompts as never);
    await expect(runVerifier(config, 'FINGERPRINT-B')).resolves.toBe(false);

    expect(prompts.promptHostKeyChanged).toHaveBeenCalledWith({
      host: 'jump.example.com',
      port: 22,
      previousFingerprint: 'FINGERPRINT-A',
      fingerprint: 'FINGERPRINT-B'
    });
    expect(store.getTrusted('jump.example.com', 22)?.fingerprint).toBe('FINGERPRINT-A');
  });

  it('replaces the stored fingerprint when the user accepts the change', async () => {
    const store = new HostKeyStore(new MemoryMemento());
    await store.trust('jump.example.com', 22, 'FINGERPRINT-A');
    const prompts = {
      promptTrust: vi.fn().mockResolvedValue(false),
      promptHostKeyChanged: vi.fn().mockResolvedValue(true)
    };

    const config = await buildSshConnectConfig('c1', ssh, secrets, store, prompts as never);
    await expect(runVerifier(config, 'FINGERPRINT-B')).resolves.toBe(true);

    expect(store.getTrusted('jump.example.com', 22)?.fingerprint).toBe('FINGERPRINT-B');
    expect(prompts.promptTrust).not.toHaveBeenCalled();
  });
});
