import { createServer, type Server } from 'node:net';
import { Client } from 'ssh2';
import type { ConnectionConfig } from '../config/schema';
import { buildSshConnectConfig, type HostKeyPrompts, type SshSecretProvider } from './sshConnect';
import type { HostKeyStore } from './HostKeyStore';

export interface SshTunnelDeps {
  secrets: SshSecretProvider;
  hostKeyStore: HostKeyStore;
  prompts: HostKeyPrompts;
  buildConnectConfig?: typeof buildSshConnectConfig;
  createClient?: () => Client;
  createServer?: typeof createServer;
}

export class SshTunnel {
  private client?: Client;
  private server?: Server;
  private localPort?: number;
  private disposed = false;
  private onDisconnectHandler?: () => void;
  private endpoint?: { host: string; port: number };
  private pending?: Promise<{ host: string; port: number }>;

  setOnDisconnect(handler: () => void): void {
    this.onDisconnectHandler = handler;
  }

  isOpen(): boolean {
    return this.endpoint !== undefined;
  }

  async connect(
    config: ConnectionConfig,
    deps: SshTunnelDeps
  ): Promise<{ host: string; port: number }> {
    if (!config.ssh?.enabled) {
      return { host: config.host, port: config.port };
    }
    if (this.endpoint) {
      return this.endpoint;
    }
    if (!this.pending) {
      this.pending = this.openTunnel(config, deps).finally(() => {
        this.pending = undefined;
      });
    }
    return this.pending;
  }

  private async openTunnel(
    config: ConnectionConfig,
    deps: SshTunnelDeps
  ): Promise<{ host: string; port: number }> {
    const ssh = config.ssh;
    if (!ssh?.enabled) {
      return { host: config.host, port: config.port };
    }

    this.disposed = false;

    const buildConfig = deps.buildConnectConfig ?? buildSshConnectConfig;
    const sshConfig = await buildConfig(
      config.id,
      ssh,
      deps.secrets,
      deps.hostKeyStore,
      deps.prompts
    );

    const createClient = deps.createClient ?? (() => new Client());
    const client = createClient();
    this.client = client;

    client.on('close', () => {
      this.endpoint = undefined;
      if (!this.disposed) {
        this.onDisconnectHandler?.();
      }
    });

    await new Promise<void>((resolve, reject) => {
      client.once('ready', resolve);
      client.once('error', reject);
      client.connect(sshConfig);
    });

    const buildServer = deps.createServer ?? createServer;
    const server = buildServer((socket) => {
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
    this.endpoint = { host: '127.0.0.1', port: this.localPort };
    return this.endpoint;
  }

  dispose(): void {
    this.disposed = true;
    this.server?.close();
    this.client?.end();
    this.server = undefined;
    this.client = undefined;
    this.localPort = undefined;
    this.endpoint = undefined;
    this.pending = undefined;
    this.onDisconnectHandler = undefined;
  }
}
