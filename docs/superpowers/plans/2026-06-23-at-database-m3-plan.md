# AT Database M3 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付 `at-database-0.3.0.vsix`：SSH 隧道（密码/私钥 + Host Key）、连接池与稳定性、Redis 全量 UI（TreeView + Browser）。

**Architecture:** 增量模块 — `ssh/` 提供隧道；`ConnectionService` 统一隧道解析、池化、超时与重连；`RedisClient` 独立路径；SQL 驱动消费 `ResolvedConnectOptions`；Redis 自研 Vue Webview。

**Tech Stack:** TypeScript、Vue 3、Pinia、`ssh2`、`ioredis`、`pg`、`mysql2`、zod、vitest

**设计规格:** `docs/superpowers/specs/2026-06-23-at-database-m3-design.md`

---

## 文件结构（M3 结束时）

| 路径 | 职责 |
| --- | --- |
| `src/ssh/HostKeyStore.ts` | SSH host key 信任存储 |
| `src/ssh/sshConnect.ts` | 构建 ssh2 ConnectConfig + hostVerifier |
| `src/ssh/SshTunnel.ts` | 单连接本地端口转发 |
| `src/ssh/SshTunnelManager.ts` | connectionId → 隧道 |
| `src/db/ConnectionService.ts` | 隧道 + 池 + 超时 + 重连 |
| `src/db/schemaCache.ts` | 元数据 TTL 60s |
| `src/db/RedisClient.ts` | ioredis SCAN/GET/SET/TTL/DEL |
| `src/webview/RedisBrowserPanel.ts` | Redis Webview 宿主 |
| `webview/views/RedisBrowser.vue` | key 列表 + value 面板 |
| `webview/stores/redisBrowser.ts` | Redis Panel 状态 |
| `webview/redis-browser/main.ts` | Redis Webview 入口 |
| `test/ssh/HostKeyStore.test.ts` | Host key 测试 |
| `test/db/schemaCache.test.ts` | 缓存 TTL 测试 |
| `test/db/RedisClient.test.ts` | Redis mock 测试 |

---

## 阶段 A：SSH 隧道

### Task 1: 版本基线与依赖

**Files:**
- Modify: `package.json`, `package.base.json`, `esbuild.config.mjs`, `scripts/package-variant.mjs`

- [ ] **Step 1: 版本升至 0.3.0**

`package.json` 与 `package.base.json` 的 `version` 改为 `"0.3.0"`。

- [ ] **Step 2: 添加运行时依赖**

```json
"dependencies": {
  "ssh2": "^1.16.0",
  "ioredis": "^5.6.1"
}
```

- [ ] **Step 3: 添加类型依赖**

```json
"devDependencies": {
  "@types/ssh2": "^1.15.5"
}
```

- [ ] **Step 4: 更新 esbuild external**

`esbuild.config.mjs` extension context：

```javascript
external: ['vscode', 'pg', 'mysql2', 'ssh2', 'ioredis']
```

- [ ] **Step 5: 更新 package-variant**

`scripts/package-variant.mjs`：

```javascript
const RUNTIME_DEPENDENCIES = ['pg', 'mysql2', 'ioredis', 'ssh2'];
```

- [ ] **Step 6: 安装并 typecheck**

```bash
npm install
npm run typecheck
```

Expected: 无类型错误

- [ ] **Step 7: Commit**

```bash
git add package.json package.base.json package-lock.json esbuild.config.mjs scripts/package-variant.mjs
git commit -m "chore: bump to 0.3.0 and add ssh2/ioredis deps"
```

---

### Task 2: Schema 扩展（redis + ssh）

**Files:**
- Modify: `src/config/schema.ts`
- Modify: `test/config/schema.test.ts`

- [ ] **Step 1: 写失败测试 — redis 连接**

在 `test/config/schema.test.ts` 增加：

```typescript
it('parses redis connection with db index', () => {
  const config = parseConnectionConfig({
    id: 'redis-1',
    label: 'cache',
    driver: 'redis',
    host: '127.0.0.1',
    port: 6379,
    database: '0'
  });
  expect(config.driver).toBe('redis');
});

it('parses ssh tunnel config without secrets', () => {
  const config = parseConnectionConfig({
    id: 'pg-ssh',
    label: 'prod',
    driver: 'postgresql',
    host: '10.0.0.5',
    port: 5432,
    database: 'app',
    username: 'app',
    ssl: false,
    ssh: {
      enabled: true,
      host: 'jump.example.com',
      port: 22,
      username: 'deploy',
      auth: 'password'
    }
  });
  expect(config.ssh?.enabled).toBe(true);
});

it('rejects postgresql without database', () => {
  expect(() =>
    parseConnectionConfig({
      id: 'pg-1',
      label: 'bad',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      username: 'postgres'
    })
  ).toThrow();
});
```

删除或改写 `rejects unsupported driver in M1` 测试为 `parses redis connection`。

- [ ] **Step 2: 运行测试确认失败**

```bash
npm test -- test/config/schema.test.ts
```

Expected: FAIL

- [ ] **Step 3: 实现 schema**

`src/config/schema.ts`：

```typescript
import { z } from 'zod';

const sshConfigSchema = z.object({
  enabled: z.boolean(),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().min(1),
  auth: z.enum(['password', 'privateKey']),
  privateKeyPath: z.string().optional()
});

const baseConnectionFields = {
  id: z.string().min(1),
  label: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  ssl: z.boolean().default(false),
  ssh: sshConfigSchema.optional()
};

const sqlConnectionSchema = z
  .object({
    ...baseConnectionFields,
    driver: z.enum(['postgresql', 'mysql']),
    database: z.string().min(1),
    username: z.string().min(1)
  })
  .superRefine((value, ctx) => {
    if (value.ssh?.enabled && value.ssh.auth === 'privateKey' && !value.ssh.privateKeyPath) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'privateKeyPath required', path: ['ssh', 'privateKeyPath'] });
    }
  });

const redisConnectionSchema = z.object({
  ...baseConnectionFields,
  driver: z.literal('redis'),
  database: z.string().regex(/^\d+$/).default('0'),
  username: z.string().optional()
});

const connectionConfigSchema = z.discriminatedUnion('driver', [
  sqlConnectionSchema,
  redisConnectionSchema
]);

export type ConnectionConfig = z.infer<typeof connectionConfigSchema>;
export type SshConfig = z.infer<typeof sshConfigSchema>;

export function parseConnectionConfig(input: unknown): ConnectionConfig {
  return connectionConfigSchema.parse(input);
}

export function parseConnectionConfigList(input: unknown): ConnectionConfig[] {
  return z.array(connectionConfigSchema).parse(input);
}
```

- [ ] **Step 4: 运行测试**

```bash
npm test -- test/config/schema.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/config/schema.ts test/config/schema.test.ts
git commit -m "feat: extend connection schema for redis and ssh"
```

---

### Task 3: ConnectionManager SSH secrets

**Files:**
- Modify: `src/config/ConnectionManager.ts`
- Create: `test/config/ConnectionManager.test.ts`

- [ ] **Step 1: 写失败测试**

```typescript
import { describe, expect, it, vi } from 'vitest';
import { ConnectionManager } from '../../src/config/ConnectionManager';

describe('ConnectionManager ssh secrets', () => {
  it('stores ssh password separately from db password', async () => {
    const store = new Map<string, unknown>();
    const secrets = new Map<string, string>();
    const manager = new ConnectionManager(
      {
        get: (key, def) => (store.get(key) as never) ?? def,
        update: async (key, value) => { store.set(key, value); }
      },
      {
        get: async (key) => secrets.get(key),
        store: async (key, value) => { secrets.set(key, value); },
        delete: async (key) => { secrets.delete(key); }
      }
    );

    await manager.saveConnection({
      id: 'c1', label: 'x', driver: 'postgresql',
      host: 'h', port: 5432, database: 'd', username: 'u', ssl: false
    }, 'db-pass');
    await manager.saveSshPassword('c1', 'ssh-pass');

    expect(await manager.getPassword('c1')).toBe('db-pass');
    expect(await manager.getSshPassword('c1')).toBe('ssh-pass');
  });
});
```

- [ ] **Step 2: 运行确认失败**

```bash
npm test -- test/config/ConnectionManager.test.ts
```

- [ ] **Step 3: 实现**

在 `ConnectionManager` 增加：

```typescript
const SSH_PASSWORD_PREFIX = 'dbManager.sshPassword.';
const SSH_PASSPHRASE_PREFIX = 'dbManager.sshPassphrase.';

async saveSshPassword(id: string, password: string): Promise<void> {
  await this.secrets.store(`${SSH_PASSWORD_PREFIX}${id}`, password);
}

async getSshPassword(id: string): Promise<string | undefined> {
  return this.secrets.get(`${SSH_PASSWORD_PREFIX}${id}`);
}

async saveSshPassphrase(id: string, passphrase: string): Promise<void> {
  await this.secrets.store(`${SSH_PASSPHRASE_PREFIX}${id}`, passphrase);
}

async getSshPassphrase(id: string): Promise<string | undefined> {
  return this.secrets.get(`${SSH_PASSPHRASE_PREFIX}${id}`);
}
```

`deleteConnection` 时同时删除 ssh secrets。

- [ ] **Step 4: 测试通过 + Commit**

```bash
npm test -- test/config/ConnectionManager.test.ts
git add src/config/ConnectionManager.ts test/config/ConnectionManager.test.ts
git commit -m "feat: store ssh credentials in SecretStorage"
```

---

### Task 4: HostKeyStore

**Files:**
- Create: `src/ssh/HostKeyStore.ts`
- Create: `test/ssh/HostKeyStore.test.ts`

- [ ] **Step 1: 从 AT Terminal 移植并改 key 前缀**

`src/ssh/HostKeyStore.ts` — 复制 `At-Terminal/src/ssh/HostKeyStore.ts`，将 `HOST_KEYS_KEY` 改为 `'dbManager.trustedHostKeys'`。

- [ ] **Step 2: 写测试**

```typescript
import { describe, expect, it } from 'vitest';
import { HostKeyStore } from '../../src/ssh/HostKeyStore';

describe('HostKeyStore', () => {
  it('trusts unknown host after explicit trust', async () => {
    const memento = new Map<string, unknown>();
    const store = new HostKeyStore({
      get: (key, def) => (memento.get(key) as never) ?? def,
      update: async (key, value) => { memento.set(key, value); }
    });
    expect(await store.check('h', 22, 'fp1')).toBe('unknown');
    await store.trust('h', 22, 'fp1');
    expect(await store.check('h', 22, 'fp1')).toBe('trusted');
    expect(await store.check('h', 22, 'fp2')).toBe('changed');
  });
});
```

- [ ] **Step 3: 运行测试 + Commit**

```bash
npm test -- test/ssh/HostKeyStore.test.ts
git add src/ssh/HostKeyStore.ts test/ssh/HostKeyStore.test.ts
git commit -m "feat: add HostKeyStore for ssh tunnel trust"
```

---

### Task 5: SshTunnel 与 sshConnect

**Files:**
- Create: `src/ssh/sshConnect.ts`
- Create: `src/ssh/SshTunnel.ts`
- Create: `test/ssh/SshTunnel.test.ts`

- [ ] **Step 1: 实现 sshConnect**

```typescript
import { readFile } from 'node:fs/promises';
import type { ConnectConfig } from 'ssh2';
import type { ConnectionConfig, SshConfig } from '../config/schema';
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
    hostVerifier: async (hashedKey) => {
      const status = await hostKeyStore.check(ssh.host, ssh.port, hashedKey);
      if (status === 'trusted') return true;
      if (status === 'changed') return false;
      const approved = await promptTrust(hashedKey);
      if (approved) await hostKeyStore.trust(ssh.host, ssh.port, hashedKey);
      return approved;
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

- [ ] **Step 2: 实现 SshTunnel**

`SshTunnel.ts` 核心：

```typescript
import { createServer, type Server } from 'node:net';
import { Client } from 'ssh2';
import type { ConnectionConfig } from '../config/schema';
import type { buildSshConnectConfig } from './sshConnect';

export class SshTunnel {
  private client?: Client;
  private server?: Server;
  private localPort?: number;

  async connect(
    config: ConnectionConfig,
    buildConfig: typeof buildSshConnectConfig extends (...args: infer A) => infer R ? (...args: A) => R : never,
    ...buildArgs: Parameters<typeof buildSshConnectConfig> extends [infer _, ...infer Rest] ? Rest : never
  ): Promise<{ host: string; port: number }> {
    if (!config.ssh?.enabled) {
      return { host: config.host, port: config.port };
    }

    const sshConfig = await buildConfig(config.id, config.ssh, ...buildArgs);
    const client = new Client();
    this.client = client;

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
    if (!address || typeof address === 'string') throw new Error('Failed to bind local tunnel port');
    this.localPort = address.port;
    return { host: '127.0.0.1', port: this.localPort };
  }

  dispose(): void {
    this.server?.close();
    this.client?.end();
    this.server = undefined;
    this.client = undefined;
    this.localPort = undefined;
  }

  onClose(handler: () => void): void {
    this.client?.on('close', handler);
  }
}
```

（实现时简化 `buildConfig` 注入，避免过度复杂的类型体操。）

- [ ] **Step 3: mock ssh2 单测** — 验证 `ssh.enabled=false` 时返回原始 host/port；mock `Client` 验证 `forwardOut` 被调用。

- [ ] **Step 4: Commit**

```bash
git add src/ssh/sshConnect.ts src/ssh/SshTunnel.ts test/ssh/SshTunnel.test.ts
git commit -m "feat: add ssh tunnel with local port forwarding"
```

---

### Task 6: SshTunnelManager

**Files:**
- Create: `src/ssh/SshTunnelManager.ts`

- [ ] **Step 1: 实现**

```typescript
export class SshTunnelManager {
  private readonly tunnels = new Map<string, SshTunnel>();

  async ensureTunnel(
    config: ConnectionConfig,
    deps: { /* hostKeyStore, secrets, promptTrust */ }
  ): Promise<{ host: string; port: number }> {
    if (!config.ssh?.enabled) {
      return { host: config.host, port: config.port };
    }
    let tunnel = this.tunnels.get(config.id);
    if (!tunnel) {
      tunnel = new SshTunnel();
      this.tunnels.set(config.id, tunnel);
    }
    return tunnel.connect(config, buildSshConnectConfig, config.id, config.ssh, deps.secrets, deps.hostKeyStore, deps.promptTrust);
  }

  dispose(connectionId: string): void {
    this.tunnels.get(connectionId)?.dispose();
    this.tunnels.delete(connectionId);
  }

  disposeAll(): void {
    for (const id of [...this.tunnels.keys()]) this.dispose(id);
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add src/ssh/SshTunnelManager.ts
git commit -m "feat: add SshTunnelManager per connectionId"
```

---

### Task 7: ResolvedConnectOptions + 驱动接入隧道

**Files:**
- Create: `src/db/resolveConnect.ts`
- Modify: `src/db/PgClient.ts`, `src/db/MysqlClient.ts`
- Modify: `src/tree/ConnectionsTreeProvider.ts`

- [ ] **Step 1: 定义 ResolvedConnectOptions**

```typescript
// src/db/resolveConnect.ts
import type { ConnectionConfig } from '../config/schema';
import type { DbConnectOptions } from './DbClient';

export interface ResolvedConnectOptions extends DbConnectOptions {
  resolvedHost: string;
  resolvedPort: number;
}

export function toDriverOptions(resolved: ResolvedConnectOptions): DbConnectOptions {
  return {
    ...resolved,
    config: { ...resolved.config, host: resolved.resolvedHost, port: resolved.resolvedPort }
  };
}
```

- [ ] **Step 2: PgClient.connect 使用 config.host/port**（已如此，无需大改）

- [ ] **Step 3: 在 ConnectionsTreeProvider 引入隧道**

临时在 tree provider 构造注入 `SshTunnelManager` + `HostKeyStore` + `ConnectionManager`；`getChildren` 对 Connection 展开时：

```typescript
const tunnel = await tunnelManager.ensureTunnel(connection, deps);
const client = createDbClient(connection.driver);
const options = toDriverOptions({
  config: connection,
  password,
  resolvedHost: tunnel.host,
  resolvedPort: tunnel.port
});
const databases = await client.listDatabases(options);
```

捕获错误：设置 `ConnectionTreeItem` 的 `description` 为错误信息，`iconPath` 用 error 主题色。

- [ ] **Step 4: extension.ts 组装 SshTunnelManager**

`promptTrust` 使用 `vscode.window.showWarningMessage` + Trust / Cancel。

- [ ] **Step 5: 手工验证 + Commit**

```bash
npm run typecheck && npm test
git add src/db/resolveConnect.ts src/tree/ConnectionsTreeProvider.ts src/extension.ts
git commit -m "feat: route tree expansion through ssh tunnel"
```

---

### Task 8: 连接表单 SSH UI

**Files:**
- Modify: `webview/components/connection/DriverTabs.vue`
- Modify: `webview/stores/connectionForm.ts`
- Modify: `webview/views/ConnectionForm.vue`
- Modify: `webview/i18n/en.json`

- [ ] **Step 1: DriverTabs 三列 + redis**

`drivers` 增加 `{ value: 'redis', label: 'Redis' }`；`grid-template-columns: repeat(3, ...)`。

- [ ] **Step 2: connectionForm store 扩展**

```typescript
ssh: {
  enabled: false,
  host: '',
  port: 22,
  username: '',
  auth: 'password' as 'password' | 'privateKey',
  privateKeyPath: ''
},
sshPassword: '',
sshPassphrase: ''
```

`payload()` 返回 `ssh` 字段（不含 sshPassword 明文进 globalState persist，仅 submit/test 时发送）。

- [ ] **Step 3: ConnectionForm.vue SSH 折叠区**

- Enable checkbox
- 条件显示 SSH Host/Port/User/Auth/KeyPath/SSH Password
- Redis 时隐藏 username 或标 optional；database 标签改为 "DB Index"

- [ ] **Step 4: i18n 键**

`connectionForm.sshTitle`, `connectionForm.sshEnable`, `connectionForm.dbIndex`, 等。

- [ ] **Step 5: Commit**

```bash
git add webview/components/connection/DriverTabs.vue webview/stores/connectionForm.ts webview/views/ConnectionForm.vue webview/i18n/en.json
git commit -m "feat: add ssh and redis fields to connection form"
```

---

### Task 9: ConnectionFormPanel 隧道测试与保存

**Files:**
- Modify: `src/webview/ConnectionFormPanel.ts`

- [ ] **Step 1: 注入 SshTunnelManager + HostKeyStore**

`ConnectionFormPanel.open` 签名增加 `tunnelManager`, `hostKeyStore`。

- [ ] **Step 2: parseConnectionConfig 使用完整 payload**

含 `driver: 'redis'`、`ssh` 对象；保存时：

```typescript
await manager.saveConnection(config, password);
if (payload.sshPassword) await manager.saveSshPassword(config.id, String(payload.sshPassword));
if (payload.sshPassphrase) await manager.saveSshPassphrase(config.id, String(payload.sshPassphrase));
```

- [ ] **Step 3: testConnection 走隧道**

```typescript
const endpoint = await tunnelManager.ensureTunnel(config, deps);
const options = toDriverOptions({ config, password, resolvedHost: endpoint.host, resolvedPort: endpoint.port });
if (config.driver === 'redis') {
  await redisClient.testConnection(options);
} else {
  await getClient(config.driver).testConnection(options);
}
```

测试后若为新连接测试，**不**保留隧道（`tunnelManager.dispose(config.id)`）除非已保存。

- [ ] **Step 4: data-initial-connection 含 ssh（不含密码）**

- [ ] **Step 5: Commit**

```bash
git add src/webview/ConnectionFormPanel.ts src/extension.ts
git commit -m "feat: test and save connections through ssh tunnel"
```

---

### Task 10: 阶段 A 打包验收

- [ ] **Step 1: 全量测试**

```bash
npm run typecheck && npm test && npm run package:base
```

- [ ] **Step 2: 手工清单**

- [ ] 直连 PG/MySQL 仍正常
- [ ] SSH 密码连接内网 PG：测试连接成功、Tree 展开
- [ ] SSH 私钥连接成功
- [ ] 未知 host key 弹窗；信任后重连成功
- [ ] Host key 变更被拒绝

- [ ] **Step 3: Commit（若有修复）**

---

## 阶段 B：稳定性

### Task 11: ConnectionService 骨架

**Files:**
- Create: `src/db/ConnectionService.ts`

- [ ] **Step 1: 实现 withSql / withRedis 入口**

```typescript
export class ConnectionService {
  constructor(
    private readonly manager: ConnectionManager,
    private readonly tunnelManager: SshTunnelManager,
    private readonly hostKeyStore: HostKeyStore,
    private readonly promptTrust: (fp: string) => Promise<boolean>
  ) {}

  private readonly pool = new Map<string, PooledConnection>();

  async resolveEndpoint(config: ConnectionConfig): Promise<{ host: string; port: number }> {
    return this.tunnelManager.ensureTunnel(config, {
      secrets: this.manager,
      hostKeyStore: this.hostKeyStore,
      promptTrust: this.promptTrust
    });
  }

  async withSql<T>(connectionId: string, fn: (options: ResolvedConnectOptions) => Promise<T>): Promise<T> {
    const config = await this.requireConfig(connectionId);
    if (config.driver === 'redis') throw new Error('Not a SQL connection');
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

  disposeAll(): void {
    for (const pooled of this.pool.values()) pooled.dispose();
    this.pool.clear();
    this.tunnelManager.disposeAll();
  }
}
```

- [ ] **Step 2: extension.ts deactivate 调用 disposeAll**

- [ ] **Step 3: Commit**

```bash
git add src/db/ConnectionService.ts src/extension.ts
git commit -m "feat: add ConnectionService lifecycle shell"
```

---

### Task 12: SQL 连接池化

**Files:**
- Modify: `src/db/PgClient.ts`, `src/db/MysqlClient.ts`
- Modify: `src/webview/QueryPanel.ts`, `src/tree/ConnectionsTreeProvider.ts`

- [ ] **Step 1: PgClient 增加池模式**

新增 `PgPooledSession` 或由 `ConnectionService` 持有 `pg.Client`：

```typescript
// ConnectionService 内
async getPgClient(options: ResolvedConnectOptions): Promise<Client> {
  const key = options.config.id;
  const pooled = this.pool.get(key);
  if (pooled?.pg) return pooled.pg;
  const client = new Client({ /* host: resolvedHost, port: resolvedPort, ... */ });
  await client.connect();
  this.pool.set(key, { pg: client, dispose: () => client.end() });
  return client;
}
```

- [ ] **Step 2: 重构 PgClient.executeQuery** — 接受可选 `externalClient?: Client`；有则复用且不 `end()`。

- [ ] **Step 3: QueryPanel 改调 ConnectionService.withSql**

替换直接 `createDbClient` + `testConnection` 路径。

- [ ] **Step 4: Tree provider 改调 ConnectionService + schemaCache**

- [ ] **Step 5: Commit**

```bash
git add src/db/ConnectionService.ts src/db/PgClient.ts src/db/MysqlClient.ts src/webview/QueryPanel.ts src/tree/ConnectionsTreeProvider.ts
git commit -m "feat: pool sql connections via ConnectionService"
```

---

### Task 13: 查询超时 30s

**Files:**
- Modify: `src/db/ConnectionService.ts`
- Create: `test/db/queryTimeout.test.ts`

- [ ] **Step 1: 实现 withTimeout**

```typescript
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}
```

- [ ] **Step 2: QueryPanel executeQuery 包装 30s**

```typescript
await withTimeout(
  connectionService.withSql(id, (opts) => client.executeQuery(opts, sql)),
  30_000,
  'Query timed out after 30s'
);
```

- [ ] **Step 3: 测试 + Commit**

```bash
npm test -- test/db/queryTimeout.test.ts
git commit -m "feat: add 30s query timeout"
```

---

### Task 14: SSH 断开重连

**Files:**
- Modify: `src/ssh/SshTunnel.ts`, `src/db/ConnectionService.ts`

- [ ] **Step 1: tunnel.onClose 回调**

`SshTunnel.connect` 注册 `client.on('close')` → 触发 `onDisconnect` 事件。

- [ ] **Step 2: ConnectionService 处理断开**

```typescript
private async handleTunnelDisconnect(connectionId: string): Promise<void> {
  const pooled = this.pool.get(connectionId);
  if (pooled) {
    pooled.dispose();
    this.pool.delete(connectionId);
  }
  this.tunnelManager.dispose(connectionId);
  try {
    const config = await this.requireConfig(connectionId);
    await this.resolveEndpoint(config); // 重试 1 次
  } catch {
    this.markDisconnected(connectionId);
  }
}
```

- [ ] **Step 3: TreeView refresh 显示断开状态**

- [ ] **Step 4: Commit**

```bash
git commit -m "feat: retry ssh tunnel once on disconnect"
```

---

### Task 15: Schema 缓存 TTL 60s

**Files:**
- Create: `src/db/schemaCache.ts`
- Create: `test/db/schemaCache.test.ts`

- [ ] **Step 1: 实现 schemaCache**

```typescript
interface CacheEntry<T> { value: T; expiresAt: number }

export class SchemaCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();

  async get<T>(key: string, loader: () => Promise<T>, ttlMs = 60_000): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > now) return hit.value as T;
    const value = await loader();
    this.entries.set(key, { value, expiresAt: now + ttlMs });
    return value;
  }

  invalidateConnection(connectionId: string): void {
    for (const key of this.entries.keys()) {
      if (key.startsWith(`${connectionId}:`)) this.entries.delete(key);
    }
  }
}
```

- [ ] **Step 2: Tree listDatabases/listTables 走缓存**

键：`${connectionId}:databases`、`${connectionId}:${db}:tables`。

- [ ] **Step 3: saveConnection/deleteConnection 时 invalidate**

- [ ] **Step 4: 测试 TTL + Commit**

```bash
npm test -- test/db/schemaCache.test.ts
git commit -m "feat: add 60s schema metadata cache"
```

---

## 阶段 C：Redis UI

### Task 16: RedisClient

**Files:**
- Create: `src/db/RedisClient.ts`
- Create: `src/db/redisTypes.ts`
- Create: `test/db/RedisClient.test.ts`

- [ ] **Step 1: 定义 RedisKeyDetail 类型**

```typescript
export type RedisValue =
  | { type: 'string'; value: string }
  | { type: 'hash'; value: Record<string, string> }
  | { type: 'list'; value: string[] }
  | { type: 'set'; value: string[] }
  | { type: 'zset'; value: Array<{ member: string; score: number }> }
  | { type: 'stream'; value: Array<{ id: string; fields: Record<string, string> }> };

export interface RedisKeyDetail {
  key: string;
  type: RedisValue['type'];
  value: RedisValue['value'];
  ttl: number;
  truncated: boolean;
}
```

- [ ] **Step 2: 实现 RedisClient**

- `createRedis(options: ResolvedConnectOptions): Redis` — `db: Number(config.database ?? 0)`
- `scanKeys` — `SCAN cursor MATCH pattern COUNT 100`
- `getKey` — `TYPE` + 按类型 `GET`/`HGETALL`/`LRANGE`/`SMEMBERS`/`ZRANGE`/`XRANGE`
- 超 256KB：`truncated: true`，截断字符串

- [ ] **Step 3: mock ioredis 测试 scan + get string/hash**

- [ ] **Step 4: Commit**

```bash
git add src/db/RedisClient.ts src/db/redisTypes.ts test/db/RedisClient.test.ts
git commit -m "feat: add RedisClient with scan and typed get"
```

---

### Task 17: Redis TreeView

**Files:**
- Modify: `src/tree/TreeItems.ts`
- Modify: `src/tree/ConnectionsTreeProvider.ts`
- Modify: `src/extension.ts`

- [ ] **Step 1: 新增 TreeItem 类**

```typescript
export class RedisKeysFolder extends vscode.TreeItem {
  constructor(public readonly connectionId: string) {
    super('Keys (*)', vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'redisKeys';
  }
}

export class RedisKeyTreeItem extends vscode.TreeItem {
  constructor(connectionId: string, public readonly key: string) {
    super(key, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'redisKey';
  }
}
```

- [ ] **Step 2: getChildren 分支**

`driver === 'redis'` → 返回 `[new RedisKeysFolder(id)]`；展开 folder → `redisClient.scanKeys`。

- [ ] **Step 3: 命令 dbManager.openRedis** — 双击 redis 连接或 key 打开 Browser

- [ ] **Step 4: Commit**

```bash
git add src/tree/TreeItems.ts src/tree/ConnectionsTreeProvider.ts src/extension.ts package.base.json
git commit -m "feat: add redis key tree lazy loading"
```

---

### Task 18: RedisBrowserPanel 消息路由

**Files:**
- Create: `src/webview/RedisBrowserPanel.ts`
- Create: `src/webview/redisPanelRegistry.ts`

- [ ] **Step 1: 面板注册表 MAX_REDIS_PANELS = 4**

- [ ] **Step 2: 实现消息处理**

处理 `redisScan`, `redisGet`, `redisSet`, `redisSetTtl`, `redisDelete`；删除前 `vscode.window.showWarningMessage` 确认。

- [ ] **Step 3: open(connection, connectionService, redisClient)**

- [ ] **Step 4: Commit**

```bash
git add src/webview/RedisBrowserPanel.ts src/webview/redisPanelRegistry.ts
git commit -m "feat: add RedisBrowserPanel message routing"
```

---

### Task 19: RedisBrowser Vue Webview

**Files:**
- Create: `webview/redis-browser/main.ts`
- Create: `webview/redis-browser/index.css`
- Create: `webview/views/RedisBrowser.vue`
- Create: `webview/stores/redisBrowser.ts`
- Modify: `esbuild.config.mjs`
- Modify: `src/webview/assets.ts`

- [ ] **Step 1: esbuild 入口**

```javascript
['webview/redis-browser/main.ts', 'dist/webview/redis-browser.js']
```

- [ ] **Step 2: redisBrowser store**

状态：`pattern`, `keys`, `cursor`, `selectedKey`, `detail`, `loading`, `error`。

- [ ] **Step 3: RedisBrowser.vue 布局**

- 顶栏：pattern input、Refresh、TTL 显示/编辑
- 左栏：key 列表 + Load more
- 右栏：按 type 渲染；string/hash 可编辑；Save / Delete 按钮

- [ ] **Step 4: main.ts 挂载 RedisBrowserShell**（对齐 query-workspace 模式）

- [ ] **Step 5: Commit**

```bash
git add webview/redis-browser webview/views/RedisBrowser.vue webview/stores/redisBrowser.ts esbuild.config.mjs src/webview/assets.ts
git commit -m "feat: add RedisBrowser vue webview"
```

---

### Task 20: Redis 连接表单与测试

**Files:**
- Modify: `src/webview/ConnectionFormPanel.ts`
- Modify: `src/db/ConnectionService.ts`

- [ ] **Step 1: testConnection / save 支持 redis driver**

- [ ] **Step 2: newQuery 命令过滤 redis 连接**（仅 SQL 连接出现在 SQL picker）

- [ ] **Step 3: 全量测试 + 打包**

```bash
npm run typecheck && npm test && npm run package:base
ls -la at-database-0.3.0.vsix
```

- [ ] **Step 4: Commit**

```bash
git commit -m "feat: complete redis connection and browser flow"
```

---

### Task 21: 测试补齐与 README

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-06-23-at-database-design.md` §M3 勾选（可选）

- [ ] **Step 1: README 更新 M3 scope**

- M3 scope：SSH、Redis、稳定性
- M3 completed checklist
- 第二期 MCP preview 保留

- [ ] **Step 2: 手工验收清单**（见 M3 设计 §13）

- [ ] **Step 3: 最终 Commit**

```bash
git add README.md
git commit -m "docs: complete M3 milestone at-database-0.3.0"
```

---

## 计划自检

| M3 设计 § | 对应 Task |
| --- | --- |
| SSH 隧道 | Task 5–9 |
| Host Key | Task 4 |
| 连接池 | Task 11–12 |
| 超时 30s | Task 13 |
| SSH 重连 | Task 14 |
| Schema 缓存 | Task 15 |
| Redis 驱动 | Task 16 |
| Redis TreeView | Task 17 |
| Redis Browser | Task 18–19 |
| 连接表单 redis+ssh | Task 8–9, 20 |
| 打包 0.3.0 | Task 1, 20 |
| 4 Redis Panel 上限 | Task 18 |

---

## 执行方式

Plan complete and saved to `docs/superpowers/plans/2026-06-23-at-database-m3-plan.md`.

**两种执行选项：**

1. **Subagent-Driven（推荐）** — 每个 Task 派一个子 agent，Task 之间做审查，按阶段 A→B→C 推进  
2. **Inline Execution** — 在本会话按 Task 顺序直接实现，每阶段末设检查点

你想用哪种方式开始实现？
