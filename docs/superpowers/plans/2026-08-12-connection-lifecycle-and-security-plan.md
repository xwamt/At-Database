# Connection Lifecycle and Security Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the SSH tunnel resource leak, make every panel reach the database through `ConnectionService`, and close the SSL / SQL-literal / host-key security gaps found in the 2026-08-12 audit.

**Architecture:** `ConnectionService` becomes the single gateway for all database access — it owns the pool, the SSH tunnel, and the schema cache, and disposing a connection now really disposes it. `SshTunnel` becomes idempotent so repeated `ensureTunnel` calls reuse one SSH client instead of stacking new ones. Panels lose their hand-assembled `{ config, password }` options. A small `Logger` gives previously-silent failures somewhere to go.

**Tech Stack:** TypeScript 5.9 (strict), Node 20, VS Code extension API, `pg` / `mysql2` / `ioredis` / `ssh2`, Vue 3 + Pinia webviews, vitest 3.

**Branch:** `fix/connection-lifecycle-and-security` (already created from `feat/at-database-m3`).

---

## File Structure

| File | Responsibility | Change |
|---|---|---|
| `src/diagnostics/logger.ts` | Level-tagged log formatting, decoupled from `vscode` | Create |
| `src/ssh/sshConnect.ts` | Build `ConnectConfig`; host-key trust and change prompts | Modify |
| `src/ssh/SshTunnel.ts` | One SSH client + one local forwarding server per connection | Modify |
| `src/db/ConnectionService.ts` | Pool + tunnel + schema-cache lifecycle | Modify |
| `src/webview/TableStructurePanel.ts` | Table structure webview host | Modify |
| `src/webview/TableDataPanel.ts` | Table data webview host | Modify |
| `src/webview/QueryPanel.ts` | Query workspace webview host | Modify |
| `src/webview/ConnectionFormPanel.ts` | Connection form webview host | Modify |
| `src/db/sqlIdentifiers.ts` | Shared identifier quoting + placeholder rendering | Modify |
| `src/db/sqlPagination.ts` | Build paged SQL with bound parameters | Modify |
| `src/db/sqlUpdate.ts`, `sqlInsert.ts`, `sqlDelete.ts` | Grid DML builders | Modify (drop duplicated `placeholder`) |
| `src/db/DbClient.ts`, `PgClient.ts`, `MysqlClient.ts` | Driver adapters, now parameter-aware | Modify |
| `src/db/sslOptions.ts` | Resolve driver TLS options from connection config | Create |
| `src/config/schema.ts` | Connection config schema | Modify |
| `src/extension.ts` | Composition root | Modify |
| `webview/stores/connectionForm.ts`, `webview/views/ConnectionForm.vue`, `webview/i18n/en.json` | SSL trust toggle in the form | Modify |

---

## Ground Rules

- Run `npm test` after every implementation step. Run `npm run typecheck` before every commit.
- Never claim a step passes without pasting the command output into your own reasoning first.
- One commit per task. Do not squash tasks together.
- Do not touch `docs/server-inspection/` — it is intentionally untracked.

---

### Task 1: Diagnostic logger

Silent `catch {}` blocks in `ConnectionService` currently swallow dispose and reconnect failures. Later tasks need a place to send them. The formatting logic lives in a `vscode`-free module so it is unit-testable.

**Files:**
- Create: `src/diagnostics/logger.ts`
- Create: `test/diagnostics/logger.test.ts`
- Modify: `src/extension.ts`

- [ ] **Step 1: Write the failing test**

Create `test/diagnostics/logger.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import { createLogger, createNoopLogger, formatLogEntry } from '../../src/diagnostics/logger';

describe('formatLogEntry', () => {
  it('renders level and message when there is no cause', () => {
    expect(formatLogEntry('INFO', 'tunnel opened')).toBe('[INFO] tunnel opened');
  });

  it('appends the message of an Error cause', () => {
    expect(formatLogEntry('WARN', 'dispose failed', new Error('socket hang up'))).toBe(
      '[WARN] dispose failed — socket hang up'
    );
  });

  it('stringifies a non-Error cause', () => {
    expect(formatLogEntry('ERROR', 'boom', 42)).toBe('[ERROR] boom — 42');
  });
});

describe('createLogger', () => {
  it('writes formatted lines to the sink', () => {
    const sink = vi.fn();
    createLogger(sink).warn('dispose failed', new Error('closed'));
    expect(sink).toHaveBeenCalledWith('[WARN] dispose failed — closed');
  });
});

describe('createNoopLogger', () => {
  it('accepts every level without throwing', () => {
    const logger = createNoopLogger();
    expect(() => {
      logger.info('a');
      logger.warn('b', new Error('c'));
      logger.error('d', 'e');
    }).not.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/diagnostics/logger.test.ts`
Expected: FAIL — `Failed to resolve import "../../src/diagnostics/logger"`

- [ ] **Step 3: Write the implementation**

Create `src/diagnostics/logger.ts`:

```ts
export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

export interface Logger {
  info(message: string): void;
  warn(message: string, cause?: unknown): void;
  error(message: string, cause?: unknown): void;
}

export function formatLogEntry(level: LogLevel, message: string, cause?: unknown): string {
  if (cause === undefined) {
    return `[${level}] ${message}`;
  }
  return `[${level}] ${message} — ${describeCause(cause)}`;
}

export function createLogger(sink: (line: string) => void): Logger {
  return {
    info: (message) => sink(formatLogEntry('INFO', message)),
    warn: (message, cause) => sink(formatLogEntry('WARN', message, cause)),
    error: (message, cause) => sink(formatLogEntry('ERROR', message, cause))
  };
}

export function createNoopLogger(): Logger {
  return {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
  };
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run test/diagnostics/logger.test.ts`
Expected: PASS — 5 tests

- [ ] **Step 5: Wire an output channel in the composition root**

In `src/extension.ts`, add to the import block:

```ts
import { createLogger } from './diagnostics/logger';
```

Then inside `activate`, immediately after `const sshTunnelManager = new SshTunnelManager();`:

```ts
  const outputChannel = vscode.window.createOutputChannel('AT Database');
  const logger = createLogger((line) => outputChannel.appendLine(line));
  context.subscriptions.push(outputChannel);
```

`logger` is unused until Task 4 — that is expected and does not fail `tsc` (unused locals are not enabled).

- [ ] **Step 6: Verify and commit**

Run: `npm run typecheck && npm test`
Expected: typecheck clean; 38 test files, 168 tests passing

```bash
git add src/diagnostics/logger.ts test/diagnostics/logger.test.ts src/extension.ts
git commit -m "feat: add diagnostic logger and output channel"
```

---

### Task 2: Make the SSH tunnel idempotent

`SshTunnelManager.ensureTunnel` reuses the `SshTunnel` instance but calls `connect()` unconditionally, and `connect()` overwrites `this.client` / `this.server` without closing the previous ones. Every database operation on an SSH-backed connection leaks one `ssh2.Client` and one listening TCP server.

The fix lives entirely in `SshTunnel`: cache the endpoint, dedupe concurrent calls, and clear the cache when the SSH client closes so reconnect still works. `SshTunnelManager` needs no change once `connect()` is idempotent.

**Files:**
- Modify: `src/ssh/SshTunnel.ts`
- Test: `test/ssh/SshTunnel.test.ts`

- [ ] **Step 1: Write the failing tests**

In `test/ssh/SshTunnel.test.ts`, add this helper directly below the existing `createDeps` function (around line 53):

```ts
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
```

Then add these three tests inside the `describe('SshTunnel', ...)` block, just before its closing `});`:

```ts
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/ssh/SshTunnel.test.ts`
Expected: FAIL — the first two new tests report `expected 2 to be 1` because `ClientMock` is constructed on every `connect` call. The third test passes already.

- [ ] **Step 3: Write the implementation**

Replace the whole body of the `SshTunnel` class in `src/ssh/SshTunnel.ts` (lines 15–92) with:

```ts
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
      deps.promptTrust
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run test/ssh/SshTunnel.test.ts`
Expected: PASS — 7 tests, including the four pre-existing ones

- [ ] **Step 5: Verify and commit**

Run: `npm run typecheck && npm test`
Expected: typecheck clean; all tests passing

```bash
git add src/ssh/SshTunnel.ts test/ssh/SshTunnel.test.ts
git commit -m "fix: reuse the open ssh tunnel instead of reconnecting per query"
```

---

### Task 3: Warn on host key changes and group the prompts

When a host key changes, `sshConnect.ts` calls `verify(false)` with no explanation, and `HostKeyStore.forget` has no caller — a user whose server was legitimately rebuilt has no way to recover. This task adds a change prompt and, at the same time, replaces the loose `promptTrust` parameter with a `HostKeyPrompts` object so signatures do not keep growing.

**Files:**
- Modify: `src/ssh/sshConnect.ts`
- Modify: `src/ssh/SshTunnel.ts`
- Modify: `src/db/ConnectionService.ts`
- Modify: `src/webview/ConnectionFormPanel.ts`
- Modify: `src/extension.ts`
- Test: `test/ssh/sshConnect.test.ts` (create)

- [ ] **Step 1: Write the failing test**

Create `test/ssh/sshConnect.test.ts`:

```ts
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

    const config = await buildSshConnectConfig('c1', ssh, secrets, store, prompts);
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

    const config = await buildSshConnectConfig('c1', ssh, secrets, store, prompts);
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

    const config = await buildSshConnectConfig('c1', ssh, secrets, store, prompts);
    await expect(runVerifier(config, 'FINGERPRINT-B')).resolves.toBe(true);

    expect(store.getTrusted('jump.example.com', 22)?.fingerprint).toBe('FINGERPRINT-B');
    expect(prompts.promptTrust).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/ssh/sshConnect.test.ts`
Expected: FAIL — `buildSshConnectConfig` still takes a bare `promptTrust` function, so `prompts.promptTrust` is never called and the changed-key cases do not prompt.

- [ ] **Step 3: Rewrite the host verifier**

Replace lines 1–52 of `src/ssh/sshConnect.ts` with:

```ts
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
```

- [ ] **Step 4: Thread `prompts` through `SshTunnelDeps`**

In `src/ssh/SshTunnel.ts`, change the import on line 4 and the `SshTunnelDeps` interface:

```ts
import { buildSshConnectConfig, type HostKeyPrompts, type SshSecretProvider } from './sshConnect';
```

```ts
export interface SshTunnelDeps {
  secrets: SshSecretProvider;
  hostKeyStore: HostKeyStore;
  prompts: HostKeyPrompts;
  buildConnectConfig?: typeof buildSshConnectConfig;
  createClient?: () => Client;
}
```

In `openTunnel`, change the `buildConfig` call from `deps.promptTrust` to `deps.prompts`:

```ts
    const sshConfig = await buildConfig(
      config.id,
      ssh,
      deps.secrets,
      deps.hostKeyStore,
      deps.prompts
    );
```

- [ ] **Step 5: Update the SshTunnel test fixtures**

In `test/ssh/SshTunnel.test.ts`, replace the `createDeps` function (lines 44–53) with:

```ts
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
```

- [ ] **Step 6: Update `ConnectionService` to hold prompts**

In `src/db/ConnectionService.ts`, add to the imports:

```ts
import type { HostKeyPrompts } from '../ssh/sshConnect';
```

Change the constructor's fourth parameter (line 31) from

```ts
    private readonly promptTrust: (fingerprint: string) => Promise<boolean>,
```

to

```ts
    private readonly prompts: HostKeyPrompts,
```

and update the deps object inside `resolveEndpoint` (lines 50–54):

```ts
      {
        secrets: this.manager,
        hostKeyStore: this.hostKeyStore,
        prompts: this.prompts
      },
```

- [ ] **Step 7: Update `ConnectionFormPanel`**

In `src/webview/ConnectionFormPanel.ts`, change `buildTunnelDeps` (lines 65–88) so its third parameter and returned field are the prompts object:

```ts
function buildTunnelDeps(
  manager: ConnectionManager,
  hostKeyStore: HostKeyStore,
  prompts: HostKeyPrompts,
  payload: Record<string, unknown>
): SshTunnelDeps {
  return {
    secrets: {
      getSshPassword: async (id) => {
        if (payload.sshPassword) {
          return String(payload.sshPassword);
        }
        return manager.getSshPassword(id);
      },
      getSshPassphrase: async (id) => {
        if (payload.sshPassphrase) {
          return String(payload.sshPassphrase);
        }
        return manager.getSshPassphrase(id);
      }
    },
    hostKeyStore,
    prompts
  };
}
```

Add `import type { HostKeyPrompts } from '../ssh/sshConnect';` to the imports, change the `promptTrust` parameter of `ConnectionFormPanel.open` (line 113) to `prompts: HostKeyPrompts`, and update the call site on line 155 to `buildTunnelDeps(manager, hostKeyStore, prompts, payload)`.

- [ ] **Step 8: Build the prompts in the composition root**

In `src/extension.ts`, replace the `promptTrust` constant (lines 27–35) with:

```ts
  const prompts: HostKeyPrompts = {
    promptTrust: async (fingerprint) => {
      const result = await vscode.window.showWarningMessage(
        `Unknown SSH host key fingerprint: ${fingerprint}. Trust this host?`,
        { modal: true },
        'Trust',
        'Cancel'
      );
      return result === 'Trust';
    },
    promptHostKeyChanged: async ({ host, port, previousFingerprint, fingerprint }) => {
      const result = await vscode.window.showWarningMessage(
        `The SSH host key for ${host}:${port} has CHANGED. This can mean a man-in-the-middle attack, or that the server was rebuilt.`,
        {
          modal: true,
          detail: `Previously trusted: ${previousFingerprint ?? 'unknown'}\nOffered now: ${fingerprint}`
        },
        'Trust the new key',
        'Cancel'
      );
      return result === 'Trust the new key';
    }
  };
```

Add `import type { HostKeyPrompts } from './ssh/sshConnect';` to the imports, then replace every remaining `promptTrust` argument with `prompts` — in the `ConnectionService` constructor call (line 41) and in both `ConnectionFormPanel.open` calls (lines 62 and 83).

- [ ] **Step 9: Run tests to verify they pass**

Run: `npm run typecheck && npm test`
Expected: typecheck clean; `test/ssh/sshConnect.test.ts` 3 tests passing, `test/ssh/SshTunnel.test.ts` still 7 passing

- [ ] **Step 10: Commit**

```bash
git add src/ssh src/db/ConnectionService.ts src/webview/ConnectionFormPanel.ts src/extension.ts test/ssh
git commit -m "feat: prompt before trusting a changed ssh host key"
```

---

### Task 4: Make `invalidateConnection` actually release the connection

`ConnectionService.invalidateConnection` only clears the schema cache, so editing or deleting a connection leaves a live pooled client pointed at the old address and credentials. This task makes it dispose the pool and the tunnel too, routes dispose failures to the logger, and adds the first unit test for `ConnectionService`.

**Files:**
- Modify: `src/db/ConnectionService.ts`
- Modify: `src/extension.ts`
- Test: `test/db/ConnectionService.test.ts` (create)

- [ ] **Step 1: Write the failing test**

Create `test/db/ConnectionService.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';

const { PgClientMock, pgConnectMock, pgEndMock } = vi.hoisted(() => ({
  PgClientMock: vi.fn(),
  pgConnectMock: vi.fn(),
  pgEndMock: vi.fn()
}));

vi.mock('pg', () => ({ Client: PgClientMock }));
vi.mock('mysql2/promise', () => ({ default: { createConnection: vi.fn() } }));
vi.mock('ioredis', () => ({ default: vi.fn() }));
vi.mock('../../src/db/RedisClient', () => ({ createRedis: vi.fn() }));

import { ConnectionService } from '../../src/db/ConnectionService';
import { createNoopLogger } from '../../src/diagnostics/logger';

function baseConfig(): ConnectionConfig {
  return {
    id: 'c1',
    label: 'test',
    driver: 'postgresql',
    host: 'db.example.com',
    port: 5432,
    database: 'app',
    username: 'dbuser',
    ssl: false
  };
}

function createService() {
  const manager = {
    getConnection: vi.fn().mockResolvedValue(baseConfig()),
    getPassword: vi.fn().mockResolvedValue('secret'),
    getSshPassword: vi.fn().mockResolvedValue(undefined),
    getSshPassphrase: vi.fn().mockResolvedValue(undefined)
  };
  const tunnelManager = {
    ensureTunnel: vi.fn().mockResolvedValue({ host: 'db.example.com', port: 5432 }),
    dispose: vi.fn(),
    disposeAll: vi.fn()
  };
  const prompts = {
    promptTrust: vi.fn().mockResolvedValue(true),
    promptHostKeyChanged: vi.fn().mockResolvedValue(false)
  };

  const service = new ConnectionService(
    manager as never,
    tunnelManager as never,
    {} as never,
    prompts,
    undefined,
    createNoopLogger()
  );

  return { service, manager, tunnelManager };
}

describe('ConnectionService', () => {
  beforeEach(() => {
    PgClientMock.mockReset();
    pgConnectMock.mockReset();
    pgEndMock.mockReset();
    pgConnectMock.mockResolvedValue(undefined);
    pgEndMock.mockResolvedValue(undefined);
    PgClientMock.mockImplementation(() => ({ connect: pgConnectMock, end: pgEndMock }));
  });

  it('reuses one pooled client across calls for the same database', async () => {
    const { service } = createService();

    const first = await service.withSql('c1', async (options) => options.pgClient);
    const second = await service.withSql('c1', async (options) => options.pgClient);

    expect(second).toBe(first);
    expect(PgClientMock).toHaveBeenCalledTimes(1);
  });

  it('closes the pooled client and the ssh tunnel on invalidate', async () => {
    const { service, tunnelManager } = createService();
    await service.withSql('c1', async () => undefined);

    await service.invalidateConnection('c1');

    expect(pgEndMock).toHaveBeenCalledTimes(1);
    expect(tunnelManager.dispose).toHaveBeenCalledWith('c1');
  });

  it('builds a fresh client after invalidate', async () => {
    const { service } = createService();
    await service.withSql('c1', async () => undefined);
    await service.invalidateConnection('c1');
    await service.withSql('c1', async () => undefined);

    expect(PgClientMock).toHaveBeenCalledTimes(2);
  });

  it('still disposes the tunnel when closing a pooled client throws', async () => {
    const { service, tunnelManager } = createService();
    await service.withSql('c1', async () => undefined);
    pgEndMock.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(service.invalidateConnection('c1')).resolves.toBeUndefined();
    expect(tunnelManager.dispose).toHaveBeenCalledWith('c1');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/db/ConnectionService.test.ts`
Expected: FAIL — the constructor does not accept a sixth `logger` argument, and `invalidateConnection` neither ends the pooled client nor disposes the tunnel. The "closes the pooled client" and "builds a fresh client" cases fail on assertions; the others fail to compile until Step 3 lands.

- [ ] **Step 3: Write the implementation**

In `src/db/ConnectionService.ts`, add to the imports:

```ts
import { createNoopLogger, type Logger } from '../diagnostics/logger';
```

Add a sixth constructor parameter after `onStatusChange`:

```ts
    private readonly onStatusChange?: () => void,
    private readonly logger: Logger = createNoopLogger()
  ) {}
```

Replace `invalidateConnection` (lines 39–41) with:

```ts
  async invalidateConnection(connectionId: string): Promise<void> {
    this.schemaCache.invalidateConnection(connectionId);
    await this.disposePoolForConnection(connectionId);
    this.tunnelManager.dispose(connectionId);
    this.disconnected.delete(connectionId);
  }
```

Replace `disposePoolForConnection` (lines 253–261) with:

```ts
  private async disposePoolForConnection(connectionId: string): Promise<void> {
    const prefix = `${connectionId}:`;
    const doomed = [...this.pool.entries()].filter(
      ([key]) => key === connectionId || key.startsWith(prefix)
    );

    for (const [key] of doomed) {
      this.pool.delete(key);
    }

    await Promise.all(
      doomed.map(async ([key, pooled]) => {
        try {
          await pooled.dispose();
        } catch (error) {
          this.logger.warn(`Failed to close pooled client ${key}`, error);
        }
      })
    );
  }
```

Replace `handleTunnelDisconnect` (lines 233–251) with:

```ts
  private async handleTunnelDisconnect(connectionId: string): Promise<void> {
    if (this.reconnecting.has(connectionId)) {
      return;
    }
    this.reconnecting.add(connectionId);

    try {
      await this.disposePoolForConnection(connectionId);
      this.tunnelManager.dispose(connectionId);
      try {
        const config = await this.requireConfig(connectionId);
        await this.resolveEndpoint(config);
      } catch (error) {
        this.logger.warn(`SSH tunnel reconnect failed for ${connectionId}`, error);
        this.markDisconnected(connectionId);
      }
    } finally {
      this.reconnecting.delete(connectionId);
    }
  }
```

Replace `disposeAll` (lines 274–280) with:

```ts
  async disposeAll(): Promise<void> {
    const pooled = [...this.pool.values()];
    this.pool.clear();

    await Promise.all(
      pooled.map(async (entry) => {
        try {
          await entry.dispose();
        } catch (error) {
          this.logger.warn('Failed to close pooled client during shutdown', error);
        }
      })
    );

    this.tunnelManager.disposeAll();
  }
```

- [ ] **Step 4: Update the composition root**

In `src/extension.ts`, pass the logger built in Task 1 as the sixth constructor argument:

```ts
  connectionService = new ConnectionService(
    connectionManager,
    sshTunnelManager,
    hostKeyStore,
    prompts,
    () => treeProvider?.refresh(),
    logger
  );
```

Both `ConnectionFormPanel.open` `onSaved` callbacks (lines 56–59 and 77–80) must await the invalidation:

```ts
        async (connectionId) => {
          await connectionService?.invalidateConnection(connectionId);
          treeProvider.refresh();
        },
```

The delete command body (lines 95–97) becomes:

```ts
      await connectionService?.invalidateConnection(item.connection.id);
      await connectionManager.deleteConnection(item.connection.id);
      treeProvider.refresh();
```

And `deactivate` (lines 212–215) becomes:

```ts
export function deactivate(): Thenable<void> | undefined {
  const pending = connectionService?.disposeAll();
  connectionService = undefined;
  return pending;
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run test/db/ConnectionService.test.ts`
Expected: PASS — 4 tests

Run: `npm run typecheck && npm test`
Expected: typecheck clean; all tests passing

- [ ] **Step 6: Commit**

```bash
git add src/db/ConnectionService.ts src/extension.ts test/db/ConnectionService.test.ts
git commit -m "fix: dispose the pool and ssh tunnel when a connection is invalidated"
```

---

### Task 5: Route `TableStructurePanel` through `ConnectionService`

`TableStructurePanel` builds `{ config: connection, password }` by hand, so the driver connects to `config.host` / `config.port` — the real database address, not the tunnel endpoint. Table structure is therefore unreachable for any SSH-backed connection, and each request opens an unpooled connection.

**Files:**
- Modify: `src/webview/TableStructurePanel.ts`
- Modify: `src/extension.ts`
- Test: `test/webview/panelConnectionRouting.test.ts` (create)

- [ ] **Step 1: Write the failing test**

This is an architectural fitness test: it asserts no panel reaches for credentials directly. Create `test/webview/panelConnectionRouting.test.ts`:

```ts
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PANELS = ['src/webview/TableStructurePanel.ts'];

function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${relativePath}`, import.meta.url)), 'utf8');
}

describe('webview panels route database access through ConnectionService', () => {
  it.each(PANELS)('%s does not read connection passwords itself', (panel) => {
    expect(readSource(panel)).not.toContain('getPassword(');
  });

  it.each(PANELS)('%s does not hand-assemble driver options', (panel) => {
    expect(readSource(panel)).not.toMatch(/config:\s*(connection|queryConnection)\b/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/webview/panelConnectionRouting.test.ts`
Expected: FAIL — both assertions fail; the source contains `manager.getPassword(` and `{ config: connection, password }`

- [ ] **Step 3: Write the implementation**

In `src/webview/TableStructurePanel.ts`, replace the `ConnectionManager` import on line 3 with:

```ts
import type { ConnectionService } from '../db/ConnectionService';
```

Change the fifth parameter of `open` (line 21) from `manager: ConnectionManager` to:

```ts
    connectionService: ConnectionService,
```

Replace the message handler body (lines 63–70) with:

```ts
      try {
        const client = getClient(connection.driver);
        const structure = await connectionService.withSql(
          connection.id,
          (options) => client.getTableStructure(options, database, table),
          { database }
        );
```

- [ ] **Step 4: Update the call site**

In `src/extension.ts`, the `dbManager.showTableStructure` command (lines 162–169) passes `sqlService` instead of `connectionManager`:

```ts
      TableStructurePanel.open(
        context,
        structureConnection,
        item.database,
        item.table,
        sqlService,
        createDbClient
      );
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run test/webview/panelConnectionRouting.test.ts`
Expected: PASS — 2 tests

Run: `npm run typecheck && npm test`
Expected: typecheck clean; all tests passing

- [ ] **Step 6: Commit**

```bash
git add src/webview/TableStructurePanel.ts src/extension.ts test/webview/panelConnectionRouting.test.ts
git commit -m "fix: load table structure through ConnectionService so ssh tunnels apply"
```

---

### Task 6: Route `TableDataPanel` read paths through `ConnectionService`

`TableDataPanel` uses `withSql` only for the commit transaction. Every read — `listColumns`, `getTableStructure`, `isView`, `executeQuery` — goes through hand-built options, which bypasses both the tunnel and the pool, and none of them has a timeout. This task introduces one `runSql` helper and routes all five call sites through it.

**Files:**
- Modify: `src/webview/TableDataPanel.ts`
- Modify: `src/extension.ts`
- Test: `test/webview/panelConnectionRouting.test.ts`

- [ ] **Step 1: Extend the failing test**

In `test/webview/panelConnectionRouting.test.ts`, widen the `PANELS` list:

```ts
const PANELS = [
  'src/webview/TableStructurePanel.ts',
  'src/webview/TableDataPanel.ts',
  'src/webview/QueryPanel.ts'
];
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/webview/panelConnectionRouting.test.ts`
Expected: FAIL — `TableDataPanel.ts` fails both assertions (`manager.getPassword(` on line 99, `config: queryConnection` on line 102). `QueryPanel.ts` already passes.

- [ ] **Step 3: Write the implementation**

In `src/webview/TableDataPanel.ts`, replace the `ConnectionManager` import on line 3 with:

```ts
import type { DbConnectOptions } from '../db/DbClient';
import { withTimeout } from '../db/withTimeout';
```

(`DbClient` and `SupportedDriver` are already imported on line 6 — extend that import rather than duplicating it.)

Remove the `manager: ConnectionManager,` parameter from `open` (line 42).

Immediately after the `tableMeta` initialiser (after line 54), add the helper:

```ts
    const runSql = <T>(fn: (options: DbConnectOptions) => Promise<T>): Promise<T> =>
      withTimeout(
        connectionService.withSql(connection.id, fn, { database }),
        30_000,
        'Query timed out after 30s'
      );
```

Replace the four lines that open the message handler body (lines 99–102) with a single line:

```ts
      const client = getClient(connection.driver);
```

Rewrite the `ready` / `reload` branch body (lines 105–129) as:

```ts
        try {
          if (columnMeta.length === 0) {
            columnMeta = await runSql((options) => client.listColumns(options, database, table));
          }
          const structure = await runSql((options) =>
            client.getTableStructure(options, database, table)
          );
          const isView = await runSql((options) => client.isView(options, database, table));
          const editability = resolveTableEditability({ structure, isView });
          tableMeta = {
            editable: editability.editable,
            primaryKeyColumns: editability.primaryKeyColumns,
            readOnlyColumns: structure.columns
              .filter((column) => isBinaryDataType(column.dataType))
              .map((column) => column.name),
            reason: editability.reason
          };
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, `${baseSql} LIMIT 50`)),
            columnMeta
          );
          panel.webview.postMessage({
            type: 'queryResult',
            panelId,
            result,
            tableMeta
          });
        } catch (error) {
```

In the `fetchPage` branch, replace lines 147–150 with:

```ts
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, pageSql)),
            columnMeta
          );
```

In the `commit` branch, replace lines 164–184 with:

```ts
          if (columnMeta.length === 0) {
            columnMeta = await runSql((options) => client.listColumns(options, database, table));
          }
          const statements = buildGridCommitStatements({
            driver: connection.driver,
            table,
            changes: parseGridChanges(message.changes),
            allowedColumns: columnMeta.map((column) => column.name)
          });
          await runSql((options) => client.executeTransaction(options, statements));
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, `${baseSql} LIMIT 50`)),
            columnMeta
          );
          panel.webview.postMessage({ type: 'queryResult', panelId, result, tableMeta });
```

Finally, make the commit failure message match the rest of the extension's English strings — replace line 187:

```ts
          void vscode.window.showErrorMessage(`Commit failed: ${message}`);
```

- [ ] **Step 4: Update the call site**

In `src/extension.ts`, the `dbManager.openTable` command (lines 139–147) drops the manager argument:

```ts
      TableDataPanel.open(
        context,
        queryConnection,
        item.database,
        item.table,
        sqlService,
        createDbClient
      );
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run test/webview/panelConnectionRouting.test.ts`
Expected: PASS — 6 tests (2 assertions × 3 panels)

Run: `npm run typecheck && npm test`
Expected: typecheck clean; all tests passing

- [ ] **Step 6: Commit**

```bash
git add src/webview/TableDataPanel.ts src/extension.ts test/webview/panelConnectionRouting.test.ts
git commit -m "fix: route table data reads through ConnectionService with a timeout"
```

---

### Task 7: Bind pagination filter values as parameters

`rebuildSql` inlines the filter value with only `'` doubled. MySQL honours backslash escapes by default, so a value ending in `\` consumes the following quote and lets the literal break out. This task binds the value as a real parameter, quotes the sort and filter identifiers, and — since `placeholder` is duplicated in three DML builders — lifts it into `sqlIdentifiers.ts` first.

**Files:**
- Modify: `src/db/sqlIdentifiers.ts`, `src/db/sqlUpdate.ts`, `src/db/sqlInsert.ts`, `src/db/sqlDelete.ts`
- Modify: `src/db/sqlPagination.ts`, `src/db/DbClient.ts`, `src/db/PgClient.ts`, `src/db/MysqlClient.ts`
- Modify: `src/webview/QueryPanel.ts`, `src/webview/TableDataPanel.ts`
- Test: `test/db/sqlIdentifiers.test.ts`, `test/db/sqlPagination.test.ts`, `test/db/MysqlClient.test.ts`

- [ ] **Step 1: Write the failing tests**

Add to `test/db/sqlIdentifiers.test.ts`:

```ts
import { placeholder } from '../../src/db/sqlIdentifiers';

describe('placeholder', () => {
  it('uses question marks for mysql', () => {
    expect(placeholder('mysql', 3)).toBe('?');
  });

  it('uses positional markers for postgresql', () => {
    expect(placeholder('postgresql', 3)).toBe('$3');
  });
});
```

Replace the whole body of `test/db/sqlPagination.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { rebuildSql } from '../../src/db/sqlPagination';

describe('rebuildSql', () => {
  it('binds the filter value and quotes identifiers for postgresql', () => {
    const { sql, params } = rebuildSql(
      'postgresql',
      'SELECT id, name FROM users',
      {
        offset: 20,
        limit: 10,
        sort: { column: 'name', dir: 'asc' },
        filter: { column: 'name', value: 'Ann' }
      },
      ['id', 'name']
    );

    expect(sql).toContain('ORDER BY "name" ASC');
    expect(sql).toContain('LIMIT 10 OFFSET 20');
    expect(sql).toContain(`LOWER(CONCAT('', "name")) LIKE $1`);
    expect(sql).not.toContain('Ann');
    expect(params).toEqual(['%ann%']);
  });

  it('uses question mark placeholders for mysql', () => {
    const { sql, params } = rebuildSql(
      'mysql',
      'SELECT id FROM t',
      { limit: 5, filter: { column: 'id', value: "o'brien" } },
      ['id']
    );

    expect(sql).toContain('LIKE ?');
    expect(params).toEqual(["%o'brien%"]);
  });

  it('never lets a trailing backslash reach the statement text', () => {
    const { sql, params } = rebuildSql(
      'mysql',
      'SELECT id FROM t',
      { limit: 5, filter: { column: 'id', value: "a\\'" } },
      ['id']
    );

    expect(sql).not.toContain('\\');
    expect(params).toEqual(["%a\\'%"]);
  });

  it('emits no parameters when there is no filter', () => {
    const { sql, params } = rebuildSql('postgresql', 'SELECT id FROM t', { limit: 5 }, ['id']);

    expect(sql).toContain('LIMIT 5 OFFSET 0');
    expect(params).toEqual([]);
  });

  it('rejects an unknown sort column', () => {
    expect(() =>
      rebuildSql(
        'postgresql',
        'SELECT a FROM t',
        { offset: 0, limit: 10, sort: { column: 'evil;--', dir: 'asc' } },
        ['a']
      )
    ).toThrow();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/db/sqlPagination.test.ts test/db/sqlIdentifiers.test.ts`
Expected: FAIL — `placeholder` is not exported from `sqlIdentifiers`, and `rebuildSql` still takes `(baseSql, options, allowedColumns)` and returns a string.

- [ ] **Step 3: Lift `placeholder` into `sqlIdentifiers.ts`**

Append to `src/db/sqlIdentifiers.ts`:

```ts
export function placeholder(driver: SupportedDriver, index: number): string {
  if (driver === 'mysql') {
    return '?';
  }
  return `$${index}`;
}
```

Then in each of `src/db/sqlUpdate.ts` (lines 62–67), `src/db/sqlInsert.ts` (lines 59–64) and `src/db/sqlDelete.ts` (lines 57–62), delete the local `placeholder` function and extend the existing `sqlIdentifiers` import:

```ts
import { placeholder, quoteIdentifier } from './sqlIdentifiers';
```

- [ ] **Step 4: Rewrite `rebuildSql`**

Replace lines 1–63 and the `escapeSqlLiteral` helper (lines 97–99) of `src/db/sqlPagination.ts` so the file reads:

```ts
import type { SupportedDriver } from './DbClient';
import { placeholder, quoteIdentifier } from './sqlIdentifiers';

export interface SqlSortOption {
  column: string;
  dir: 'asc' | 'desc';
}

export interface SqlFilterOption {
  column: string;
  value: string;
}

export interface RebuildSqlOptions {
  offset?: number;
  limit?: number;
  sort?: SqlSortOption;
  filter?: SqlFilterOption;
}

export interface RebuiltSql {
  sql: string;
  params: unknown[];
}

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function rebuildSql(
  driver: SupportedDriver,
  baseSql: string,
  options: RebuildSqlOptions,
  allowedColumns: string[]
): RebuiltSql {
  const normalizedBaseSql = baseSql.trim().replace(/;+\s*$/g, '');
  if (!normalizedBaseSql) {
    throw new Error('Base SQL is required');
  }

  const allowed = new Set(
    allowedColumns
      .map((column) => column.trim())
      .filter((column) => column.length > 0 && IDENTIFIER_RE.test(column))
  );

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (options.filter) {
    const filterColumn = normalizeColumn(options.filter.column, allowed, 'filter');
    const filterValue = String(options.filter.value ?? '').trim();
    if (filterValue) {
      params.push(`%${filterValue.toLowerCase()}%`);
      clauses.push(
        `WHERE LOWER(CONCAT('', ${quoteIdentifier(driver, filterColumn)})) LIKE ${placeholder(driver, params.length)}`
      );
    }
  }

  if (options.sort) {
    const sortColumn = normalizeColumn(options.sort.column, allowed, 'sort');
    const sortDirection = normalizeSortDirection(options.sort.dir);
    clauses.push(`ORDER BY ${quoteIdentifier(driver, sortColumn)} ${sortDirection}`);
  }

  if (options.limit !== undefined) {
    const limit = normalizeLimit(options.limit);
    const offset = normalizeOffset(options.offset ?? 0);
    clauses.push(`LIMIT ${limit} OFFSET ${offset}`);
  } else if (options.offset !== undefined) {
    throw new Error('Offset requires limit');
  }

  return {
    sql: `SELECT * FROM (${normalizedBaseSql}) AS atdb_page ${clauses.join(' ')}`.trim(),
    params
  };
}
```

Keep `normalizeColumn`, `normalizeSortDirection`, `normalizeOffset` and `normalizeLimit` exactly as they are. `LIMIT` and `OFFSET` stay inline because both are validated as non-negative integers and MySQL will not bind them as prepared-statement parameters.

- [ ] **Step 5: Teach the drivers to accept parameters**

In `src/db/DbClient.ts`, widen the interface method on line 29:

```ts
  executeQuery(options: DbConnectOptions, sql: string, params?: unknown[]): Promise<QueryResult>;
```

In `src/db/PgClient.ts`, change `executeQuery` (lines 29–35) and `tryGetTotalCount` (lines 272–280):

```ts
  async executeQuery(
    options: PgConnectOptions,
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult> {
    const normalizedSql = stripTrailingSemicolon(sql);
    const safeSql = ensureSelectLimit(sql);
    const session = await this.connect(options);
    try {
      const totalCount = await this.tryGetTotalCount(session.client, normalizedSql, params);
      const result = await session.client.query(safeSql, params);
```

```ts
  private async tryGetTotalCount(
    client: Client,
    sql: string,
    params: unknown[]
  ): Promise<number | undefined> {
    if (!sql) {
      return undefined;
    }

    try {
      const countResult = await client.query(
        `SELECT COUNT(*)::bigint AS total_count FROM (${sql}) AS atdb_count`,
        params
      );
```

In `src/db/MysqlClient.ts`, change `executeQuery` (lines 23–29) and `tryGetTotalCount` (lines 289–300):

```ts
  async executeQuery(
    options: DbConnectOptions,
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult> {
    const normalizedSql = stripTrailingSemicolon(sql);
    const safeSql = ensureSelectLimit(sql);
    const session = await this.connect(options);
    try {
      const totalCount = await this.tryGetTotalCount(session.connection, normalizedSql, params);
      const [rows, fields] = await session.connection.query(safeSql, params as any[]);
```

```ts
  private async tryGetTotalCount(
    connection: Connection,
    sql: string,
    params: unknown[]
  ): Promise<number | undefined> {
    if (!sql) {
      return undefined;
    }

    try {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total_count FROM (${sql}) AS atdb_count`,
        params as any[]
      );
```

- [ ] **Step 6: Update the two `rebuildSql` call sites**

In `src/webview/QueryPanel.ts`, replace lines 163–170:

```ts
          const page = rebuildSql(
            connection.driver,
            baseSql,
            parsePaginationOptions(message),
            allowedColumns
          );
          const result = await withTimeout(
            connectionService.withSql(connection.id, (options) =>
              client.executeQuery(options, page.sql, page.params)
            ),
            30_000,
            'Query timed out after 30s'
          );
```

In `src/webview/TableDataPanel.ts`, replace the `fetchPage` body written in Task 6:

```ts
          const page = rebuildSql(
            connection.driver,
            baseSql,
            parsePaginationOptions(message),
            columnMeta.map((column) => column.name)
          );
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, page.sql, page.params)),
            columnMeta
          );
```

- [ ] **Step 7: Update the MySQL driver test for the new argument**

`test/db/MysqlClient.test.ts` asserts `query` was called with exactly one argument. Both calls now receive a parameter array. Replace lines 47–51:

```ts
    expect(connection.query).toHaveBeenNthCalledWith(
      1,
      'SELECT COUNT(*) AS total_count FROM (SELECT * FROM users) AS atdb_count',
      []
    );
    expect(connection.query).toHaveBeenNthCalledWith(2, 'SELECT * FROM users LIMIT 1000', []);
```

- [ ] **Step 8: Run tests to verify they pass**

Run: `npm run typecheck && npm test`
Expected: typecheck clean; all tests passing, including the 5 rebuilt `rebuildSql` cases and the 2 new `placeholder` cases

- [ ] **Step 9: Commit**

```bash
git add src/db src/webview/QueryPanel.ts src/webview/TableDataPanel.ts test/db
git commit -m "fix: bind pagination filter values instead of inlining them"
```

---

### Task 8: Verify TLS certificates by default

Both `ConnectionService.getPgClient` and `PgClient.connect` pass `rejectUnauthorized: false` whenever SSL is enabled, so ticking "Use SSL" produces an encrypted but unauthenticated channel. This task verifies by default and adds an explicit opt-out for self-signed certificates, so existing users are not locked out.

**Files:**
- Create: `src/db/sslOptions.ts`, `test/db/sslOptions.test.ts`
- Modify: `src/config/schema.ts`, `test/config/schema.test.ts`
- Modify: `src/db/ConnectionService.ts`, `src/db/PgClient.ts`, `src/db/MysqlClient.ts`
- Modify: `src/webview/ConnectionFormPanel.ts`
- Modify: `webview/stores/connectionForm.ts`, `webview/views/ConnectionForm.vue`, `webview/i18n/en.json`
- Modify: `test/db/ConnectionService.test.ts`

- [ ] **Step 1: Write the failing test**

Create `test/db/sslOptions.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { resolveSslOptions } from '../../src/db/sslOptions';

describe('resolveSslOptions', () => {
  it('returns undefined when ssl is off', () => {
    expect(resolveSslOptions({ ssl: false, sslAllowInvalidCert: true })).toBeUndefined();
  });

  it('verifies the server certificate by default', () => {
    expect(resolveSslOptions({ ssl: true, sslAllowInvalidCert: false })).toEqual({
      rejectUnauthorized: true
    });
  });

  it('treats a missing opt-out as verify', () => {
    expect(resolveSslOptions({ ssl: true })).toEqual({ rejectUnauthorized: true });
  });

  it('skips verification only when explicitly allowed', () => {
    expect(resolveSslOptions({ ssl: true, sslAllowInvalidCert: true })).toEqual({
      rejectUnauthorized: false
    });
  });
});
```

Add to `test/config/schema.test.ts`:

```ts
  it('defaults sslAllowInvalidCert to false', () => {
    const config = parseConnectionConfig({
      id: 'c1',
      label: 'local',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres'
    });

    expect(config.sslAllowInvalidCert).toBe(false);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/db/sslOptions.test.ts test/config/schema.test.ts`
Expected: FAIL — `src/db/sslOptions` does not resolve, and `sslAllowInvalidCert` is `undefined` on the parsed config.

- [ ] **Step 3: Write the implementation**

Create `src/db/sslOptions.ts`:

```ts
export interface SslConfigInput {
  ssl: boolean;
  sslAllowInvalidCert?: boolean;
}

/**
 * Resolves the TLS options handed to `pg` and `mysql2`.
 * Certificate verification is only skipped when the user explicitly opted in.
 */
export function resolveSslOptions(
  config: SslConfigInput
): { rejectUnauthorized: boolean } | undefined {
  if (!config.ssl) {
    return undefined;
  }
  return { rejectUnauthorized: config.sslAllowInvalidCert !== true };
}
```

In `src/config/schema.ts`, extend `baseConnectionFields` (lines 24–30):

```ts
const baseConnectionFields = {
  id: z.string().min(1),
  label: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  ssl: z.boolean().default(false),
  sslAllowInvalidCert: z.boolean().default(false)
};
```

- [ ] **Step 4: Use it in all four connection sites**

In `src/db/ConnectionService.ts`, add `import { resolveSslOptions } from './sslOptions';`, then replace the `ssl` line in `getPgClient` (line 134):

```ts
      ssl: resolveSslOptions(resolved.config),
```

and in `getMysqlConnection` (line 165):

```ts
      ssl: resolveSslOptions(resolved.config),
```

In `src/db/PgClient.ts`, add the same import and replace line 259:

```ts
      ssl: resolveSslOptions(config),
```

In `src/db/MysqlClient.ts`, add the same import and replace line 277:

```ts
      ssl: resolveSslOptions(config),
```

- [ ] **Step 5: Carry the flag through the connection form**

In `src/webview/ConnectionFormPanel.ts`, add to the `input` object inside `parsePayloadToConfig` (after line 40):

```ts
    sslAllowInvalidCert: Boolean(payload.sslAllowInvalidCert)
```

and to `initialConnectionPayload` (after line 100):

```ts
    sslAllowInvalidCert: existing.sslAllowInvalidCert,
```

In `webview/stores/connectionForm.ts`:
- add `sslAllowInvalidCert: boolean;` to `ConnectionFormState` after `ssl` (line 23)
- add `sslAllowInvalidCert: false,` to `createDefaultState` after `ssl: false,` (line 73)
- add `state.sslAllowInvalidCert = Boolean(input?.sslAllowInvalidCert);` to `hydrate` after line 113
- add `sslAllowInvalidCert: state.sslAllowInvalidCert,` to the `payload` result after line 139

In `webview/views/ConnectionForm.vue`:
- add `sslAllowInvalidCert?: boolean;` to `InitialConnection` after line 26
- add `sslAllowInvalidCert: store.state.sslAllowInvalidCert,` to the watched object after line 79
- add the nested toggle after the existing SSL toggle (after line 157):

```vue
        <label v-if="store.state.ssl" class="toggle">
          <input v-model="store.state.sslAllowInvalidCert" type="checkbox" />
          <span>{{ t('connectionForm.sslAllowInvalidCert') }}</span>
        </label>
```

In `webview/i18n/en.json`, add after the `connectionForm.ssl` entry on line 14:

```json
  "connectionForm.sslAllowInvalidCert": "Allow self-signed or invalid certificate",
```

- [ ] **Step 6: Restore the field in the ConnectionService test**

In `test/db/ConnectionService.test.ts`, `baseConfig()` should now include the field that Task 4 told you to omit:

```ts
    ssl: false,
    sslAllowInvalidCert: false
```

- [ ] **Step 7: Run tests to verify they pass**

Run: `npm run typecheck && npm test`
Expected: typecheck clean; all tests passing, including 4 new `resolveSslOptions` cases and the new schema default case

- [ ] **Step 8: Build the webview bundles to confirm the Vue change compiles**

Run: `npm run build:base`
Expected: exit 0, `dist/webview/connection-form.js` rewritten

- [ ] **Step 9: Commit**

```bash
git add src/db src/config src/webview/ConnectionFormPanel.ts webview test
git commit -m "fix: verify tls certificates unless the user opts out"
```

---

## Verification Before Handoff

- [ ] `npm run typecheck` — exit 0
- [ ] `npm test` — all files passing, at least 180 tests
- [ ] `npm run build:base` — exit 0
- [ ] `git log --oneline feat/at-database-m3..HEAD` — 8 commits, one per task
- [ ] Manual smoke test with an SSH-tunnelled PostgreSQL connection:
  - Open a table from the tree — data loads (previously failed)
  - Open table structure — columns load (previously failed)
  - Sort and filter in the grid — results are correct, no SQL error
  - Run `lsof -p $(pgrep -f "Code Helper (Plugin)" | head -1) | grep -c ESTABLISHED` before and after 20 grid refreshes — the count must not grow by 20
  - Edit the connection, save, then re-query — the new settings take effect immediately

---

## Explicitly Out of Scope

These audit findings belong to later plans and must not be touched here:

- Splitting `DbxDataGrid.vue`, `shallowRef` for row data, the `requestAnimationFrame` scroll path
- Deleting `webview/components/DataGrid/DataGrid.vue`, the three `*Shell.vue` placeholders, `webview/connection-form/index.ts`
- Typed `postMessage` contracts and zod validation of webview messages
- CI workflow, ESLint, Prettier, dependency reclassification
- `QueryPanel`'s N+1 `listColumns` schema preload, Redis full-key reads
