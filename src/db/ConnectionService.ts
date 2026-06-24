import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { HostKeyStore } from '../ssh/HostKeyStore';
import type { SshTunnelManager } from '../ssh/SshTunnelManager';
import type { ResolvedConnectOptions } from './resolveConnect';

interface PooledConnection {
  dispose(): void;
}

export class ConnectionService {
  private readonly pool = new Map<string, PooledConnection>();

  constructor(
    private readonly manager: ConnectionManager,
    private readonly tunnelManager: SshTunnelManager,
    private readonly hostKeyStore: HostKeyStore,
    private readonly promptTrust: (fingerprint: string) => Promise<boolean>
  ) {}

  async resolveEndpoint(config: ConnectionConfig): Promise<{ host: string; port: number }> {
    return this.tunnelManager.ensureTunnel(config, {
      secrets: this.manager,
      hostKeyStore: this.hostKeyStore,
      promptTrust: this.promptTrust
    });
  }

  async withSql<T>(
    connectionId: string,
    fn: (options: ResolvedConnectOptions) => Promise<T>
  ): Promise<T> {
    const config = await this.requireConfig(connectionId);
    if (config.driver === 'redis') {
      throw new Error('Not a SQL connection');
    }

    const password = await this.manager.getPassword(connectionId);
    const endpoint = await this.resolveEndpoint(config);
    const options: ResolvedConnectOptions = {
      config,
      password,
      resolvedHost: endpoint.host,
      resolvedPort: endpoint.port
    };

    return fn(options);
  }

  private async requireConfig(connectionId: string): Promise<ConnectionConfig> {
    const config = await this.manager.getConnection(connectionId);
    if (!config) {
      throw new Error(`Connection not found: ${connectionId}`);
    }
    return config;
  }

  disposeAll(): void {
    for (const pooled of this.pool.values()) {
      pooled.dispose();
    }
    this.pool.clear();
    this.tunnelManager.disposeAll();
  }
}
