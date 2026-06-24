import { readFile } from 'node:fs/promises';
import type { ConnectConfig, VerifyCallback } from 'ssh2';
import type { SshConfig } from '../config/schema';
import type { HostKeyStore } from './HostKeyStore';

export interface SshSecretProvider {
  getSshPassword(connectionId: string): Promise<string | undefined>;
  getSshPassphrase(connectionId: string): Promise<string | undefined>;
}

export async function buildSshConnectConfig(
  connectionId: string,
  ssh: SshConfig,
  secrets: SshSecretProvider,
  hostKeyStore: HostKeyStore,
  promptTrust: (fingerprint: string) => Promise<boolean>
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
          verify(false);
          return;
        }
        const approved = await promptTrust(hashedKey);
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
