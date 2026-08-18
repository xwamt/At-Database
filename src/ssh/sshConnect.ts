import { readFile } from 'node:fs/promises';
import type { ConnectConfig, VerifyCallback } from 'ssh2';
import type { SshConfig } from '../config/schema';
import type { HostKeyStore } from './HostKeyStore';

export interface SshSecretProvider {
  getSshPassword(connectionId: string): Promise<string | undefined>;
  getSshPassphrase(connectionId: string): Promise<string | undefined>;
}

export interface HostKeyChangedRequest {
  host: string;
  port: number;
  previousFingerprint?: string;
  fingerprint: string;
}

export interface HostKeyPrompts {
  /** Asked the first time a host key is seen. */
  promptTrust: (fingerprint: string) => Promise<boolean>;
  /** Asked when a previously trusted host offers a different key. */
  promptHostKeyChanged: (request: HostKeyChangedRequest) => Promise<boolean>;
}

export async function buildSshConnectConfig(
  connectionId: string,
  ssh: SshConfig,
  secrets: SshSecretProvider,
  hostKeyStore: HostKeyStore,
  prompts: HostKeyPrompts
): Promise<ConnectConfig> {
  const base: ConnectConfig = {
    host: ssh.host,
    port: ssh.port,
    username: ssh.username,
    hostHash: 'sha256',
    hostVerifier: (hashedKey: string, verify: VerifyCallback) => {
      void (async () => {
        const status = await hostKeyStore.check(ssh.host, ssh.port, hashedKey);
        if (status === 'trusted') {
          verify(true);
          return;
        }
        if (status === 'changed') {
          const previous = hostKeyStore.getTrusted(ssh.host, ssh.port);
          const accepted = await prompts.promptHostKeyChanged({
            host: ssh.host,
            port: ssh.port,
            previousFingerprint: previous?.fingerprint,
            fingerprint: hashedKey
          });
          if (accepted) {
            await hostKeyStore.forget(ssh.host, ssh.port);
            await hostKeyStore.trust(ssh.host, ssh.port, hashedKey);
          }
          verify(accepted);
          return;
        }
        const approved = await prompts.promptTrust(hashedKey);
        if (approved) await hostKeyStore.trust(ssh.host, ssh.port, hashedKey);
        verify(approved);
      })();
      return true;
    }
  };

  if (ssh.auth === 'password') {
    const password = await secrets.getSshPassword(connectionId);
    if (!password) throw new Error('Missing SSH password.');
    return { ...base, password };
  }

  if (!ssh.privateKeyPath) throw new Error('Missing private key path.');
  const privateKey = await readFile(ssh.privateKeyPath, 'utf8');
  const passphrase = await secrets.getSshPassphrase(connectionId);
  return passphrase ? { ...base, privateKey, passphrase } : { ...base, privateKey };
}
