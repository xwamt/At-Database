import { EventEmitter } from 'node:events';
import { connect as netConnect } from 'node:net';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import { HostKeyStore, type HostKeyMemento } from '../../src/ssh/HostKeyStore';
import { SshTunnel } from '../../src/ssh/SshTunnel';

class MemoryMemento implements HostKeyMemento {
  private data = new Map<string, unknown>();

  get<T>(key: string, defaultValue: T): T {
    return (this.data.has(key) ? this.data.get(key) : defaultValue) as T;
  }

  async update(key: string, value: unknown): Promise<void> {
    this.data.set(key, value);
  }
}

const { ClientMock, forwardOutMock } = vi.hoisted(() => ({
  ClientMock: vi.fn(),
  forwardOutMock: vi.fn()
}));

vi.mock('ssh2', () => ({
  Client: ClientMock
}));

function baseConfig(overrides: Partial<ConnectionConfig> = {}): ConnectionConfig {
  return {
    id: 'c1',
    label: 'test',
    driver: 'postgresql',
    host: 'db.example.com',
    port: 5432,
    database: 'app',
    username: 'dbuser',
    ssl: false,
    sslAllowInvalidCert: false,
    ...overrides
  };
}

function createDeps() {
  return {
    secrets: {
      getSshPassword: vi.fn().mockResolvedValue('ssh-pass'),
      getSshPassphrase: vi.fn().mockResolvedValue(undefined)
    },
    hostKeyStore: new HostKeyStore(new MemoryMemento()),
    prompts: {
      promptTrust: vi.fn().mockResolvedValue(true),
      promptHostKeyChanged: vi.fn().mockResolvedValue(false)
    }
  };
}

function mockReadyClient() {
  ClientMock.mockImplementation(() => {
    const client = new EventEmitter() as EventEmitter & {
      connect: ReturnType<typeof vi.fn>;
      forwardOut: typeof forwardOutMock;
      end: ReturnType<typeof vi.fn>;
    };
    client.connect = vi.fn(() => {
      queueMicrotask(() => client.emit('ready'));
    });
    client.forwardOut = forwardOutMock;
    client.end = vi.fn();
    return client;
  });
}

function tunnelConfig(): ConnectionConfig {
  return baseConfig({
    ssh: {
      enabled: true,
      host: 'jump.example.com',
      port: 22,
      username: 'sshuser',
      auth: 'password'
    }
  });
}

function tunnelDeps() {
  return {
    ...createDeps(),
    buildConnectConfig: vi.fn().mockResolvedValue({
      host: 'jump.example.com',
      port: 22,
      username: 'sshuser',
      password: 'ssh-pass'
    })
  };
}

describe('SshTunnel', () => {
  beforeEach(() => {
    ClientMock.mockReset();
    forwardOutMock.mockReset();
  });

  it('returns original host and port when ssh is disabled', async () => {
    const tunnel = new SshTunnel();
    const config = baseConfig();

    const endpoint = await tunnel.connect(config, createDeps());

    expect(endpoint).toEqual({ host: 'db.example.com', port: 5432 });
    expect(ClientMock).not.toHaveBeenCalled();
  });

  it('returns original host and port when ssh is not configured', async () => {
    const tunnel = new SshTunnel();
    const config = baseConfig({ ssh: undefined });

    const endpoint = await tunnel.connect(config, createDeps());

    expect(endpoint).toEqual({ host: 'db.example.com', port: 5432 });
    expect(ClientMock).not.toHaveBeenCalled();
  });

  it('binds a local port and forwards through ssh when enabled', async () => {
    const mockStream = new PassThrough();

    forwardOutMock.mockImplementation(
      (_srcIp, _srcPort, _dstHost, _dstPort, callback: (err: null, stream: PassThrough) => void) => {
        callback(null, mockStream);
      }
    );

    ClientMock.mockImplementation(() => {
      const client = new EventEmitter() as EventEmitter & {
        connect: ReturnType<typeof vi.fn>;
        forwardOut: typeof forwardOutMock;
        end: ReturnType<typeof vi.fn>;
      };
      client.connect = vi.fn(() => {
        queueMicrotask(() => client.emit('ready'));
      });
      client.forwardOut = forwardOutMock;
      client.end = vi.fn();
      return client;
    });

    const tunnel = new SshTunnel();
    const config = baseConfig({
      ssh: {
        enabled: true,
        host: 'jump.example.com',
        port: 22,
        username: 'sshuser',
        auth: 'password'
      }
    });

    const endpoint = await tunnel.connect(config, {
      ...createDeps(),
      buildConnectConfig: vi.fn().mockResolvedValue({
        host: 'jump.example.com',
        port: 22,
        username: 'sshuser',
        password: 'ssh-pass'
      })
    });

    expect(endpoint.host).toBe('127.0.0.1');
    expect(endpoint.port).toBeGreaterThan(0);
    expect(ClientMock).toHaveBeenCalledTimes(1);

    await new Promise<void>((resolve, reject) => {
      const socket = netConnect(endpoint.port, endpoint.host, () => {
        setTimeout(() => {
          try {
            expect(forwardOutMock).toHaveBeenCalledWith(
              '127.0.0.1',
              0,
              'db.example.com',
              5432,
              expect.any(Function)
            );
            socket.destroy();
            tunnel.dispose();
            resolve();
          } catch (error) {
            socket.destroy();
            tunnel.dispose();
            reject(error);
          }
        }, 50);
      });
      socket.on('error', reject);
    });
  });

  it('invokes onDisconnect when ssh client closes unexpectedly', async () => {
    let mockClient!: EventEmitter & {
      connect: ReturnType<typeof vi.fn>;
      forwardOut: typeof forwardOutMock;
      end: ReturnType<typeof vi.fn>;
    };

    ClientMock.mockImplementation(() => {
      mockClient = new EventEmitter() as typeof mockClient;
      mockClient.connect = vi.fn(() => {
        queueMicrotask(() => mockClient.emit('ready'));
      });
      mockClient.forwardOut = forwardOutMock;
      mockClient.end = vi.fn();
      return mockClient;
    });

    const tunnel = new SshTunnel();
    const onDisconnect = vi.fn();
    tunnel.setOnDisconnect(onDisconnect);

    const config = baseConfig({
      ssh: {
        enabled: true,
        host: 'jump.example.com',
        port: 22,
        username: 'sshuser',
        auth: 'password'
      }
    });

    await tunnel.connect(config, {
      ...createDeps(),
      buildConnectConfig: vi.fn().mockResolvedValue({
        host: 'jump.example.com',
        port: 22,
        username: 'sshuser',
        password: 'ssh-pass'
      })
    });

    mockClient.emit('close');
    expect(onDisconnect).toHaveBeenCalledTimes(1);

    tunnel.dispose();
    mockClient.emit('close');
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('reuses the open tunnel instead of dialing ssh again', async () => {
    mockReadyClient();
    const tunnel = new SshTunnel();

    const first = await tunnel.connect(tunnelConfig(), tunnelDeps());
    const second = await tunnel.connect(tunnelConfig(), tunnelDeps());

    expect(second).toEqual(first);
    expect(ClientMock).toHaveBeenCalledTimes(1);
    tunnel.dispose();
  });

  it('dedupes concurrent connect calls into a single ssh session', async () => {
    mockReadyClient();
    const tunnel = new SshTunnel();

    const [first, second] = await Promise.all([
      tunnel.connect(tunnelConfig(), tunnelDeps()),
      tunnel.connect(tunnelConfig(), tunnelDeps())
    ]);

    expect(first).toEqual(second);
    expect(ClientMock).toHaveBeenCalledTimes(1);
    tunnel.dispose();
  });

  it('opens a fresh session after dispose', async () => {
    mockReadyClient();
    const tunnel = new SshTunnel();

    await tunnel.connect(tunnelConfig(), tunnelDeps());
    tunnel.dispose();
    await tunnel.connect(tunnelConfig(), tunnelDeps());

    expect(ClientMock).toHaveBeenCalledTimes(2);
    tunnel.dispose();
  });
});
