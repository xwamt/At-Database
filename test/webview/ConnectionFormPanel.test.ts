import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import {
  ConnectionFormPanel,
  parsePayloadToConfig,
  runConnectionTest,
  TEST_CONNECTION_TIMEOUT_MS,
  type ConnectionTestDeps
} from '../../src/webview/ConnectionFormPanel';
import { createNoopLogger } from '../../src/diagnostics/logger';

const VALID_PG_PAYLOAD = {
  label: 'pg-test',
  driver: 'postgresql',
  host: 'db.local',
  port: 5432,
  database: 'app',
  username: 'postgres',
  password: 'secret',
  ssl: false,
  sslAllowInvalidCert: false,
  ssh: { enabled: false, host: '', port: 22, username: '', auth: 'password', privateKeyPath: '' }
};

function makeTestDeps(testConnection: () => Promise<void>): {
  deps: ConnectionTestDeps;
  tunnelDispose: ReturnType<typeof vi.fn>;
} {
  const tunnelDispose = vi.fn();
  const deps: ConnectionTestDeps = {
    manager: {
      getPassword: vi.fn().mockResolvedValue(undefined),
      getSshPassword: vi.fn().mockResolvedValue(undefined),
      getSshPassphrase: vi.fn().mockResolvedValue(undefined)
    } as any,
    getClient: vi.fn().mockReturnValue({ testConnection }),
    tunnelManager: {
      ensureTunnel: vi.fn().mockResolvedValue({ host: '127.0.0.1', port: 5432 }),
      dispose: tunnelDispose
    } as any,
    hostKeyStore: {} as any,
    prompts: {} as any,
    connectionService: { withRedis: vi.fn(async (_id: string, fn: any) => fn({})) } as any,
    redisClient: { testConnection: vi.fn().mockResolvedValue(undefined) } as any,
    logger: createNoopLogger()
  };
  return { deps, tunnelDispose };
}

describe('parsePayloadToConfig', () => {
  it('parses mysql payload from webview with disabled ssh and empty ssh fields', () => {
    const payload = {
      label: 'mysql-local',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'mysql',
      username: 'root',
      password: '',
      ssl: false,
      sslAllowInvalidCert: false,
      ssh: {
        enabled: false,
        host: '',
        port: 22,
        username: '',
        auth: 'password',
        privateKeyPath: ''
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.driver).toBe('mysql');
    expect(config.label).toBe('mysql-local');
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3306);
    expect(config.database).toBe('mysql');
    expect(config.username).toBe('root');
    expect(config.ssl).toBe(false);
    expect(config.sslAllowInvalidCert).toBe(false);
    expect(config.ssh).toBeUndefined();
  });

  it('parses postgresql payload with disabled ssh and falls back to 127.0.0.1 for empty host', () => {
    const payload = {
      label: 'pg-local',
      driver: 'postgresql',
      host: '',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: true,
      sslAllowInvalidCert: true,
      ssh: {
        enabled: false,
        host: '',
        port: 22,
        username: '',
        auth: 'password'
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.driver).toBe('postgresql');
    expect(config.host).toBe('127.0.0.1');
    expect(config.ssl).toBe(true);
    expect(config.sslAllowInvalidCert).toBe(true);
    expect(config.ssh).toBeUndefined();
  });

  it('parses enabled ssh tunnel with privateKey auth', () => {
    const payload = {
      label: 'remote-pg',
      driver: 'postgresql',
      host: 'internal.db',
      port: 5432,
      database: 'production',
      username: 'app',
      ssl: false,
      ssh: {
        enabled: true,
        host: 'bastion.example.com',
        port: 2222,
        username: 'ops',
        auth: 'privateKey',
        privateKeyPath: '/home/user/.ssh/id_rsa'
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.ssh).toBeDefined();
    expect(config.ssh?.enabled).toBe(true);
    expect(config.ssh?.host).toBe('bastion.example.com');
    expect(config.ssh?.port).toBe(2222);
    expect(config.ssh?.username).toBe('ops');
    expect(config.ssh?.auth).toBe('privateKey');
    expect(config.ssh?.privateKeyPath).toBe('/home/user/.ssh/id_rsa');
  });

  it('parses enabled ssh tunnel with password auth', () => {
    const payload = {
      label: 'remote-mysql',
      driver: 'mysql',
      host: '10.0.0.5',
      port: 3306,
      database: 'shop',
      username: 'shop_user',
      ssl: false,
      ssh: {
        enabled: true,
        host: 'jump.example.com',
        port: 22,
        username: 'jump_user',
        auth: 'password'
      }
    };

    const config = parsePayloadToConfig(payload);
    expect(config.ssh).toBeDefined();
    expect(config.ssh?.enabled).toBe(true);
    expect(config.ssh?.auth).toBe('password');
  });

  it('throws descriptive error on missing required label', () => {
    const payload = {
      label: '',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'app',
      username: 'root'
    };

    expect(() => parsePayloadToConfig(payload)).toThrow();
  });
});

describe('runConnectionTest', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports success and disposes the throwaway tunnel for unsaved connections', async () => {
    const { deps, tunnelDispose } = makeTestDeps(vi.fn().mockResolvedValue(undefined));
    const result = await runConnectionTest(deps, { ...VALID_PG_PAYLOAD });
    expect(result.ok).toBe(true);
    expect(tunnelDispose).toHaveBeenCalledTimes(1);
  });

  it('fails with a timed-out message when the driver never answers', async () => {
    vi.useFakeTimers();
    const { deps, tunnelDispose } = makeTestDeps(() => new Promise(() => {}));

    const pending = runConnectionTest(deps, { ...VALID_PG_PAYLOAD });
    await vi.advanceTimersByTimeAsync(TEST_CONNECTION_TIMEOUT_MS + 1);
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.message).toContain('timed out');
    expect(tunnelDispose).toHaveBeenCalledTimes(1);
  });

  it('keeps the tunnel of a saved connection alive after the test', async () => {
    const { deps, tunnelDispose } = makeTestDeps(vi.fn().mockResolvedValue(undefined));
    const result = await runConnectionTest(deps, { ...VALID_PG_PAYLOAD }, 'existing-id');
    expect(result.ok).toBe(true);
    expect(tunnelDispose).not.toHaveBeenCalled();
  });

  it('returns ok:false with the parse error for invalid payloads', async () => {
    const { deps } = makeTestDeps(vi.fn().mockResolvedValue(undefined));
    const result = await runConnectionTest(deps, { ...VALID_PG_PAYLOAD, label: '' });
    expect(result.ok).toBe(false);
    expect(result.message).toBeTruthy();
  });
});

describe('ConnectionFormPanel test cancellation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function openPanelWithFakeWebview(testConnection: () => Promise<void>) {
    const postMessage = vi.fn();
    let messageHandler: ((message: unknown) => Promise<void>) | undefined;
    const fakePanel = {
      webview: {
        html: '',
        cspSource: 'vscode-resource:',
        asWebviewUri: (uri: unknown) => String(uri),
        onDidReceiveMessage: (handler: (message: unknown) => Promise<void>) => {
          messageHandler = handler;
          return { dispose: () => undefined };
        },
        postMessage
      },
      onDidDispose: () => ({ dispose: () => undefined }),
      dispose: vi.fn()
    };
    (vscode.window as any).createWebviewPanel = vi.fn().mockReturnValue(fakePanel);

    const { deps } = makeTestDeps(testConnection);
    ConnectionFormPanel.open(
      { extensionUri: vscode.Uri.file('/ext') } as any,
      deps.manager,
      deps.getClient,
      vi.fn(),
      deps.tunnelManager,
      deps.hostKeyStore,
      deps.prompts,
      deps.connectionService,
      deps.redisClient
    );
    return { postMessage, send: (message: unknown) => messageHandler!(message) };
  }

  it('drops the late result of a cancelled test and still answers newer requests', async () => {
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let call = 0;
    const testConnection = vi.fn(() => (++call === 1 ? blocked : Promise.resolve()));

    const { postMessage, send } = openPanelWithFakeWebview(testConnection);

    const first = send({ type: 'testConnection', payload: { ...VALID_PG_PAYLOAD }, requestId: 1 });
    await send({ type: 'cancelTest', requestId: 1 });
    release!();
    await first;
    expect(postMessage).not.toHaveBeenCalled();

    await send({ type: 'testConnection', payload: { ...VALID_PG_PAYLOAD }, requestId: 2 });
    expect(postMessage).toHaveBeenCalledTimes(1);
    const message = postMessage.mock.calls[0][0] as { type: string; payload: { ok: boolean; requestId: number } };
    expect(message.type).toBe('testResult');
    expect(message.payload.requestId).toBe(2);
    expect(message.payload.ok).toBe(true);
  });
});
