import { createServer, type Server } from 'node:net';
import { Client } from 'ssh2';
import type { ConnectionConfig } from '../config/schema';
import { buildSshConnectConfig, type SshSecretProvider } from './sshConnect';
import type { HostKeyStore } from './HostKeyStore';

export interface SshTunnelDeps {
  secrets: SshSecretProvider;
  hostKeyStore: HostKeyStore;
  promptTrust: (fingerprint: string) => Promise<boolean>;
  buildConnectConfig?: typeof buildSshConnectConfig;
  createClient?: () => Client;
}

export class SshTunnel {
  private client?: Client;
  private server?: Server;
  private localPort?: number;
  private disposed = false;
  private onDisconnectHandler?: () => void;

  setOnDisconnect(handler: () => void): void {
    this.onDisconnectHandler = handler;
  }

  async connect(
    config: ConnectionConfig,
    deps: SshTunnelDeps
  ): Promise<{ host: string; port: number }> {
    if (!config.ssh?.enabled) {
      return { host: config.host, port: config.port };
    }

    const buildConfig = deps.buildConnectConfig ?? buildSshConnectConfig;
    const sshConfig = await buildConfig(
      config.id,
      config.ssh,
      deps.secrets,
      deps.hostKeyStore,
      deps.promptTrust
    );

    const createClient = deps.createClient ?? (() => new Client());
    const client = createClient();
    this.client = client;

    client.on('close', () => {
      if (!this.disposed) {
        this.onDisconnectHandler?.();
      }
    });

    await new Promise<void>((resolve, reject) => {
      client.once('ready', resolve);
      client.once('error', reject);
      client.connect(sshConfig);
    });

    const server = createServer((socket) => {
      client.forwardOut('127.0.0.1', 0, config.host, config.port, (err, stream) => {
        if (err) {
          socket.destroy();
          return;
        }
        socket.pipe(stream).pipe(socket);
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });

    this.server = server;
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind local tunnel port');
    }
    this.localPort = address.port;
    return { host: '127.0.0.1', port: this.localPort };
  }

  dispose(): void {
    this.disposed = true;
    this.server?.close();
    this.client?.end();
    this.server = undefined;
    this.client = undefined;
    this.localPort = undefined;
    this.onDisconnectHandler = undefined;
  }
}
