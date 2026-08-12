# AT Database M3 设计规格

> 状态：已评审（Brainstorming 2026-06-23，用户批准）  
> 仓库：`~/项目/At-db`  
> 上游规格：`docs/superpowers/specs/2026-06-23-at-database-design.md`  
> M2 基线：`docs/superpowers/plans/2026-06-23-at-database-m2-plan.md`（已交付 `0.2.6`）  
> SSH 参考：`~/项目/At-Terminal/src/ssh/*`（实现思路参考，At-db 独立维护）

---

## 1. 摘要

**M3 目标：** 在 M2 可安装 VSIX 基础上，交付 **`at-database-0.3.0.vsix`**，完成第一期剩余能力：**SSH 隧道**、**连接稳定性**、**Redis 全量 UI**，满足总设计 §2 第一期功能清单。

**范围决策（用户确认）：**

| 维度 | 决策 |
| --- | --- |
| 里程碑范围 | **严格第一期收尾** — Redis + SSH + 稳定性 + schema 缓存 TTL |
| 实施顺序 | **SSH 优先** → 稳定性 → Redis UI |
| Redis UI | **自研 Vue** — 对齐 M2 Webview 模式，不 Fork DBX Redis 组件 |
| SSH 认证 | **密码 + 私钥** + Host Key 确认（独立 `HostKeyStore`） |
| 架构 | **增量模块** — 新增 `ssh/`、`ConnectionService`、`RedisClient`；SQL 驱动消费解析后的 endpoint |

**出口标准：** PG + MySQL + Redis 三驱动可用；SSH 隧道下三库均可操作；连接池与断线恢复生效；Cursor 自用一周问题清零。

---

## 2. 功能范围

### 2.1 纳入 M3

| 模块 | 能力 |
| --- | --- |
| **SSH 隧道** | 连接表单 SSH 区；`ssh2` 本地端口转发；每 `connectionId` 最多一条隧道 |
| **Host Key** | 首次连接弹窗确认；`globalState` 持久化；指纹变更警告 |
| **连接池** | 按 `connectionId` 缓存客户端；`deactivate` 全释放 |
| **稳定性** | 查询超时 30s；SSH 断开自动重试 1 次；TreeView 错误状态；结构化错误回传 |
| **Schema 缓存** | 元数据 TTL 60s，连接级失效 |
| **Redis 驱动** | `ioredis`；SCAN 分页（禁止默认 `KEYS *`） |
| **Redis TreeView** | 连接 → `Keys (*)` 虚拟节点 → 懒加载 key 列表 |
| **Redis Browser** | 独立 `WebviewPanel`；pattern 搜索；value 展示/编辑；TTL；DEL 确认 |
| **连接表单** | Redis driver tab；SSH 折叠区；Redis `database` 为 db index（0–15，默认 0） |

### 2.2 明确不做（M3 或更晚）

- Jump Host / 多级跳板
- Redis Stream 写入、Pub/Sub 监控
- 连接 `color` UI 标记（总设计可选，M3 跳过）
- zh i18n（M2 仅 `en`）
- 查询历史大改、诊断/会话内省面板
- MCP 变体 / `package.mcp.json`
- ER 图、Schema diff、AI 写 SQL、数据迁移

---

## 3. 架构

### 3.1 Extension Host（扩展 M2）

```
src/
├── extension.ts                 # 注册 ConnectionService、RedisBrowserPanel
├── config/
│   ├── schema.ts                # +redis, +ssh, database optional
│   └── ConnectionManager.ts     # +sshPassword, sshPassphrase secrets
├── ssh/
│   ├── HostKeyStore.ts          # 参考 AT Terminal，key: dbManager.trustedHostKeys
│   ├── SshTunnel.ts             # 单连接隧道生命周期
│   ├── SshTunnelManager.ts      # connectionId → SshTunnel
│   └── sshConnect.ts            # buildConnectConfig + hostVerifier
├── db/
│   ├── ConnectionService.ts     # 隧道解析、池化、重连、超时
│   ├── schemaCache.ts           # TTL 60s
│   ├── RedisClient.ts           # scan/get/set/del/ttl（独立接口）
│   ├── PgClient.ts              # 接 resolved endpoint；池化由 Service 协调
│   ├── MysqlClient.ts
│   └── DbClient.ts              # SQL 接口不变
├── tree/
│   ├── ConnectionsTreeProvider.ts  # 按 driver 分支
│   └── TreeItems.ts             # +RedisKeysFolder, RedisKeyItem
└── webview/
    ├── RedisBrowserPanel.ts     # 新增
    └── ConnectionFormPanel.ts     # SSH 测试走隧道
```

### 3.2 Webview（自研 Redis）

```
webview/
├── redis-browser/
│   ├── main.ts
│   └── index.css
├── views/
│   └── RedisBrowser.vue         # key 列表 + value 面板
├── stores/
│   └── redisBrowser.ts
└── components/connection/
    └── DriverTabs.vue           # +Redis tab
```

### 3.3 数据流

**SQL 查询：**

```
Webview executeQuery
  → ConnectionService.withSql(connectionId, async (resolved) => {
        client.executeQuery(resolved, sql)
    })
      → SshTunnelManager.ensureTunnel(config, secrets)
      → pool.getOrCreate → 127.0.0.1:localPort
      → schemaCache 包装 listDatabases / listTables
  → queryResult / queryError
```

**Redis：**

```
RedisBrowser redisScan / redisGet / ...
  → ConnectionService.withRedis(connectionId, fn)
      → SshTunnelManager.ensureTunnel (若启用)
      → ioredis @ localPort
  → redisScanResult / redisKeyDetail / redisError
```

Redis **不走** `DbClient` 接口。

### 3.4 构建与打包

- **Extension：** `esbuild.config.mjs` external 增加 `ssh2`、`ioredis`
- **Webview：** 新增 `redis-browser/main.ts` → `dist/webview/redis-browser.js`
- **打包：** `RUNTIME_DEPENDENCIES = ['pg', 'mysql2', 'ioredis', 'ssh2']`；版本 `0.3.0`

---

## 4. 连接配置模型

### 4.1 Schema 扩展

```typescript
const sshConfigSchema = z.object({
  enabled: z.boolean(),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().min(1),
  auth: z.enum(['password', 'privateKey']),
  privateKeyPath: z.string().optional()
});

const connectionConfigSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  driver: z.enum(['postgresql', 'mysql', 'redis']),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  database: z.string().optional(),       // PG/MySQL 必填；Redis 为 db index 字符串 "0"–"15"
  username: z.string().optional(),       // Redis 可选
  ssl: z.boolean().default(false),
  ssh: sshConfigSchema.optional()
});
```

使用 `z.discriminatedUnion` 或 `.superRefine` 保证 PG/MySQL 的 `database`/`username` 必填。

### 4.2 SecretStorage 键

| 键 | 内容 |
| --- | --- |
| `dbManager.password.{id}` | 数据库密码 |
| `dbManager.sshPassword.{id}` | SSH 密码 |
| `dbManager.sshPassphrase.{id}` | 私钥 passphrase（可选） |

私钥**路径**存配置明文；私钥内容不进入 `globalState`。

### 4.3 Host Key

- 存储键：`dbManager.trustedHostKeys`（与 AT Terminal 的 `sshManager.trustedHostKeys` 隔离）
- 状态：`unknown` → 弹窗确认 → `trusted`；指纹变更 → `changed` 警告并拒绝

---

## 5. SSH 隧道

### 5.1 建立流程

```
用户配置 ssh.enabled
  → SshTunnelManager.ensureTunnel(connectionId, config, secrets)
  → ssh2 Client.connect(buildConnectConfig)
  → net.createServer 监听 127.0.0.1:0
  → 每个入站 TCP：client.forwardOut → 远程 config.host:config.port
  → 返回 localPort 供驱动连接
```

- 每个 `connectionId` 最多一条活跃隧道；重连时先 `dispose` 再重建。
- `testConnection`：建临时隧道 → 测 DB → 立即拆除（不入池）。

### 5.2 失败行为

- 隧道建立失败：通知 + `connectionTestResult { ok: false }`；TreeView 连接节点 `description` 显示错误。
- SSH 运行中断开：`tunnel.on('close')` → 池项标记 `disconnected` → 自动重试 1 次 → 失败则 Tree 标红，查询 Tab 返回 `queryError`。

### 5.3 明确不做

- Jump Host 链（AT Terminal `jumpHostId` 模式）
- Agent forwarding

---

## 6. ConnectionService 与稳定性

### 6.1 连接池

```typescript
interface PooledConnection {
  connectionId: string;
  tunnel?: SshTunnel;
  pgClient?: Client;
  mysqlPool?: Pool;
  redis?: Redis;
  status: 'ready' | 'disconnected' | 'error';
  lastUsed: number;
}
```

- `withSql` / `withRedis` 统一入口；`deactivate` 调用 `disposeAll()`。
- M2 每操作 `connect`/`end` 模式改为池化复用（PG 单 `Client`；MySQL `mysql2` pool size 1；Redis 单 `ioredis` 实例）。

### 6.2 超时

- `executeQuery` 默认 **30s**；超时返回 `queryError { message: 'Query timed out after 30s' }`。
- 实现：`Promise.race` + `AbortController`（pg 支持 query 取消时）或定时 reject。

### 6.3 Schema 缓存

```typescript
// schemaCache.ts
get<T>(key: string, loader: () => Promise<T>, ttlMs = 60_000): Promise<T>
invalidate(connectionId: string): void
```

缓存键示例：`${connectionId}:databases`、`${connectionId}:${database}:tables`。

失效时机：`saveConnection`、`deleteConnection`、手动 `dbManager.refreshConnection`。

---

## 7. Redis

### 7.1 RedisClient API

| 方法 | 说明 |
| --- | --- |
| `testConnection(options)` | `PING` |
| `scanKeys(options, pattern, cursor)` | `SCAN` + `MATCH` + `COUNT 100` |
| `getKey(options, key)` | 按类型返回结构化 value |
| `setKey(options, key, value, type)` | 写 string / hash 字段 |
| `setTtl(options, key, seconds)` | `EXPIRE` |
| `deleteKey(options, key)` | `DEL` |

### 7.2 类型展示策略

| Redis 类型 | 展示 | 编辑 |
| --- | --- | --- |
| string | 文本框 | 可 Save |
| hash | 字段表 | 可编辑字段值 |
| list / set / zset | 只读列表 | 否 |
| stream | 只读最近 N 条 | 否 |

- value **> 256KB**：截断 + `truncated: true` + 提示「Value too large」。
- `deleteKey`：Webview 确认对话框（不复用 SQL `destructiveSql`，独立 Redis 确认文案）。

### 7.3 TreeView

```
cache-redis (driver=redis)
  └── Keys (*)                 ← RedisKeysFolder
        ├── user:123           ← RedisKeyItem（叶子，可双击打开 Browser 并选中）
        └── session:abc
```

- 展开 `Keys`：`SCAN` 第一页；底部「Load more」用 cursor 分页。
- Pattern 默认 `*`；在 Redis Browser 顶栏可修改并 Refresh。

### 7.4 Redis Browser Panel

- 命令：`dbManager.openRedis`；双击 Redis 连接节点打开。
- 每连接一个 Panel；**最多 4 个 Redis Panel**（与 Query 8 个分开计）。
- `retainContextWhenHidden: true`。

---

## 8. 消息协议扩展

### 8.1 Webview → Extension（新增）

| type | payload |
| --- | --- |
| `redisScan` | `{ connectionId, pattern, cursor }` |
| `redisGet` | `{ connectionId, key }` |
| `redisSet` | `{ connectionId, key, value, type }` |
| `redisSetTtl` | `{ connectionId, key, seconds }` |
| `redisDelete` | `{ connectionId, key }` |

`saveConnection` / `testConnection` payload 扩展为含 `ssh` 字段及可选 `sshPassword` / `sshPassphrase`（仅传输，Extension 写入 SecretStorage）。

### 8.2 Extension → Webview（新增）

| type | payload |
| --- | --- |
| `redisScanResult` | `{ panelId, keys, cursor }` |
| `redisKeyDetail` | `{ panelId, key, type, value, ttl, truncated }` |
| `redisError` | `{ panelId, message }` |

既有 `connectionTestResult`、`queryError`、`themeChanged` 不变。

---

## 9. 连接表单 UI

### 9.1 DriverTabs

三列：`PostgreSQL` | `MySQL` | `Redis`

- Redis 默认 port `6379`；`database` 字段标签改为「DB Index」，默认 `0`；`username` 隐藏或可选。
- PG/MySQL 行为与 M2 一致。

### 9.2 SSH 区（所有 driver 共用）

折叠面板 **SSH Tunnel**：

- Enable checkbox
- SSH Host / Port / Username
- Auth: Password | Private Key
- Private Key Path（`privateKey` 时显示）
- 测试连接时一并验证 SSH + DB

---

## 10. 错误处理

| 场景 | 行为 |
| --- | --- |
| 连接失败 | 通知 + `connectionTestResult`；Tree 节点 description 错误 |
| 查询超时 | `queryError`；不冻结 Webview |
| SSH 断开 | 重试 1 次；失败标记断开，提示重连 |
| Host key 变更 | 拒绝连接 + 明确错误信息 |
| Redis 大 key | 截断展示 |
| 内联编辑冲突 | 保持 M2 行为（PK 条件 UPDATE） |

---

## 11. 测试策略

| 层级 | 内容 |
| --- | --- |
| 单元 | `schema` redis/ssh 校验；`HostKeyStore`；`schemaCache` TTL |
| 单元 | `RedisClient` mock `ioredis` |
| 单元 | `SshTunnel` mock `ssh2` forward 回调 |
| 集成 | testcontainers Redis（可选 SSH 容器，`describe.skip` 默认可） |
| 手工 | VSIX：直连三库；SSH 连内网 PG；断网重连；Redis SCAN/编辑/TTL |

---

## 12. 风险与对策

| 风险 | 对策 |
| --- | --- |
| SSH + 池化复杂度高 | SSH 阶段先打通再引入池；每阶段可 `package:base` |
| `ssh2` / `ioredis` 打包体积 | `package-variant` 仅含运行时 dep；prune test 目录 |
| Redis 类型编辑范围膨胀 | M3 仅 string/hash 可写；其余只读 |
| PgClient 池化与 M2 每操作 disconnect 冲突 | ConnectionService 统一持有连接；驱动不再 `end()` 每次操作 |

---

## 13. 里程碑验收清单

- [ ] `at-database-0.3.0.vsix` 可安装
- [ ] 连接表单支持 PG + MySQL + Redis + SSH 区
- [ ] SSH 密码/私钥 + host key 首次确认与变更警告
- [ ] SSH 下 PG/MySQL/Redis 均可连接与操作
- [ ] 连接池生效；查询 30s 超时；SSH 断开重试
- [ ] Schema 缓存 60s 生效
- [ ] Redis TreeView SCAN 懒加载
- [ ] Redis Browser：pattern、value 展示、string/hash 编辑、TTL、DEL 确认
- [ ] 最多 4 个 Redis Panel
- [ ] 自用一周问题清零

---

## 14. Spec 自检

- [x] 无 TBD / 占位章节
- [x] 与用户批准的 Brainstorming 决策一致（严格第一期、SSH 优先、自研 Redis UI、密码+私钥）
- [x] 与总设计文档 §2、§5.1、§6.3、§6.4、§M3 对齐
- [x] 明确排除 zh i18n、诊断面板、Jump Host、MCP
- [x] 消息协议与 Redis 类型策略已写明

---

## 15. 下一步

使用 **writing-plans** 生成：

`docs/superpowers/plans/2026-06-23-at-database-m3-plan.md`

执行方式推荐 **subagent-driven-development**（SSH → 稳定性 → Redis 三阶段，Task 间两阶段审查）。
