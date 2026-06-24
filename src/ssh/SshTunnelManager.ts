import type { ConnectionConfig } from '../config/schema';
import { SshTunnel, type SshTunnelDeps } from './SshTunnel';

export class SshTunnelManager {
  private readonly tunnels = new Map<string, SshTunnel>();

  async ensureTunnel(
    config: ConnectionConfig,
    deps: SshTunnelDeps,
    onDisconnect?: (connectionId: string) => void
  ): Promise<{ host: string; port: number }> {
    if (!config.ssh?.enabled) {
      return { host: config.host, port: config.port };
    }

    let tunnel = this.tunnels.get(config.id);
    if (!tunnel) {
      tunnel = new SshTunnel();
      this.tunnels.set(config.id, tunnel);
    }

    if (onDisconnect) {
      tunnel.setOnDisconnect(() => onDisconnect(config.id));
    }

    return tunnel.connect(config, deps);
  }

  dispose(connectionId: string): void {
    this.tunnels.get(connectionId)?.dispose();
    this.tunnels.delete(connectionId);
  }

  disposeAll(): void {
    for (const id of [...this.tunnels.keys()]) {
      this.dispose(id);
    }
  }
}
