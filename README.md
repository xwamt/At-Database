# AT Database (AT 数据库客户端)

**更适合 AI IDE 的数据库工作区与 MCP 工具扩展**

[![Version](https://img.shields.io/badge/version-0.1.1-blue.svg)](https://github.com/xwamt/At-Database)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

AT Database 是一款专为 VS Code、Cursor、Antigravity IDE 等现代开发者工作区设计的全功能数据库管理与开发套件。它不仅提供极致流畅的图形化数据浏览、SQL 查询与结构分析能力，还通过内置的 **AT Series MCP Bridge**，让 AI Agent（如 Claude、Cursor Agent、Copilot 等）能够安全、受控地理解并操作数据库资产。

---

## 🌟 核心特性全景

### 1. 多数据库驱动与统一管理
- **PostgreSQL / MySQL / Redis**：多数据源统一在一棵资源树中管理，支持直连与加密连接。
- **SSH 隧道生命周期与单例复用**：内置轻量级 SSH 隧道转发，支持密码与私钥认证；单连接单隧道复用，避免连接堆叠与端口泄露。
- **安全与主机密钥信任**：集成 `HostKeyStore`，首次连接提示信任确认，主机密钥变更强制拦截预警；支持 TLS/SSL 证书校验与自签名证书放行配置。
- **连接池级联销毁**：面板关闭或断开连接时，自动级联清理连接池与底层 Socket，保障 IDE 内存清爽。

### 2. Canvas 高性能数据网格 (DbxDataGrid)
- **虚拟滚动与流畅渲染**：自研 Canvas 渲染引擎，轻松承载上万行数据流畅滚动与列自适应。
- **就地编辑与批量提交**：双击单元格快速编辑，支持新增行、删除行、变更标记，支持一键批量 Commit（事务保护）或 Discard 放弃修改。
- **多列智能排序与条件筛选**：支持单列/多列组合排序，支持联动 WHERE 的高级条件筛选器。
- **快捷查找栏与剪贴板复制**：内置快捷查找条（`Cmd+F`），支持单单元格、整行或选中区域一键格式化复制。

### 3. SQL 查询工作区 (Query Workspace)
- **智能补全与多会话标签**：支持 SQL 语法高亮、表名与字段智能补全，支持多查询窗口并行工作。
- **破坏性 SQL 拦截与安全防护**：对 `DROP TABLE`、`TRUNCATE`、无 `WHERE` 条件的 `DELETE` 自动拦截并弹出高危确认框。
- **安全 Limit 自动注入**：查询语句自动限制最大返回行数，防止大表全量查询导致 IDE 冻结。
- **SQL 格式化与执行历史**：一键格式化美化 SQL，自动记录历史执行语句并支持随时回放。

### 4. 表结构与 DDL 生成器 (Table Structure)
- **多维元数据内省**：一览表字段名称、数据类型、是否可为空、默认值及字段注释。
- **索引与外键约束透视**：清晰展示主键、唯一索引、普通索引覆盖列以及外键关联关系。
- **DDL 脚本一键提取**：自动还原并生成当前表的标准 DDL 建表语句，支持一键复制。

### 5. 高级 Redis 控制台与运维工具箱
- **层级命名空间目录树**：左侧资源管理器智能识别 `:` 分隔符，以折叠目录树方式展现海量 Key，清晰查看每个命名空间键数量。
- **多 DB 独立标签页**：支持每个 Redis 数据库独立开启面板与会话隔离，标题动态标明 `[db0]`、`[db1]`。
- **全数据结构支持**：支持 String、Hash、List、Set、ZSet 以及 **Stream** 结构的解析与查看，提供十六进制 (HEX Dump) 视图与原始视图，支持在线修改与 TTL 管理。
- **Stream XADD 写入**：可视化表单支持指定 Entry ID 与字段键值对，支持 `MAXLEN` 自动修剪。
- **Pub/Sub 实时控制台**：支持 Channel 与通配 Pattern 订阅，实时接收推送消息流；支持在线发送与发布消息。
- **慢日志诊断 (Slow Log)**：内置 `SLOWLOG GET` / `SLOWLOG RESET` 慢查询诊断，提供耗时徽标等级染色、命令分词高亮与活跃客户端连接列表 (`CLIENT LIST`)。
- **交互式命令行 (CLI Console)**：集成终端级 REPL 交互控制台，支持原生命令智能分词执行、标准 RESP 格式化输出、键盘 ↑ / ↓ 方向键历史命令回溯与常用快捷指令药丸。


### 6. 高级运维：慢查询监控与进程管理 (Slow Query)
- **实时进程监控 (Processlist)**：支持 PostgreSQL (`pg_stat_activity`) 与 MySQL (`processlist`) 活跃会话实时刷新与执行耗时告警染色。
- **进程终止二次确认**：支持一键 "Cancel Query" 或 "Kill Connection"，具备安全权限与二次确认机制。
- **慢查询摘要 (Slow Query Digest)**：聚合统计 Top N 耗时 SQL，直观呈现调用频次、平均耗时与扫描行数。

### 7. 高级分析：结构比对与迁移生成 (Schema Diff)
- **跨连接 / 跨库深度比对**：支持不同环境（如本地 vs 测试库、测试库 vs 生产库）之间的表结构自动化比对。
- **差分树可视化**：直观展示新增表、删除表、修改表（列类型变更、索引增删、外键约束变动）。
- **正向迁移 DDL 生成**：自动生成合法的 `ALTER TABLE` 迁移脚本，支持直接复制或保存。

### 8. 全域国际化体系 (Global i18n)
- **多语言自动适配**：基于 `vscode.l10n` 架构，视图树、右键菜单、命令面板、Webview 界面全域支持**简体中文**与**英文**，跟随 IDE 系统语言无缝切换。

---

## 🤖 MCP 架构与 AI Agent 协同 (`at-database-mcp`)

在 `at-database-mcp` 增强版本中，插件内置了符合 AT Series 规范的 **BridgeServer** 与统一工具集，通过共享的 **AT Series MCP Hub** 供各类 AI Agent 调用：

| MCP 工具名 | 风险等级 | 工具描述 |
|---|:---:|---|
| `db_list_connections` | `read` | 获取所有已配置的数据库连接信息（敏感密码自动脱敏） |
| `db_list_tables` | `read` | 获取指定连接/数据库下的所有数据表与视图清单 |
| `db_get_table_schema` | `read` | 获取指定表的详细元数据（字段、类型、主键、索引与 DDL） |
| `db_execute_sql` | `exec` | 在指定连接执行 SQL 查询（内置 Limit 保护、超时器与大小截断） |
| `db_redis_command` | `exec` | 在指定连接执行安全、非阻塞的 Redis 单命令 |
| `db_get_slow_queries` | `read` | 获取活跃连接进程列表或慢查询统计摘要 |
| `db_schema_diff` | `read` | 对比两个数据库/表的结构差异并生成正向迁移 DDL |
| `db_export_table` | `read` | 将指定表数据导出为 CSV 或 SQL 文本片段 |

### 一键安装 MCP 配置

在 VS Code / Cursor 中按 `Cmd + Shift + P`，输入并执行：
- **`AT Database: 安装 AT 系列 MCP 配置`** (`dbManager.installMcpConfig`)

插件将自动在当前 IDE（Cursor / VS Code / Antigravity）的 MCP 配置文件中注入全局 `AT Series` 入口，所有接入的 AT 插件即可共享同一个 MCP 进程通道。

---

## 📦 两种分发版本对比

| 功能模块 | 基础版 (`at-database`) | MCP 版 (`at-database-mcp`) |
|---|:---:|:---:|
| PostgreSQL / MySQL / Redis 驱动 | ✅ 支持 | ✅ 支持 |
| SSH 隧道与安全连接池 | ✅ 支持 | ✅ 支持 |
| Canvas 数据网格与 SQL 工作区 | ✅ 支持 | ✅ 支持 |
| 表结构、Redis 浏览器、慢查询与 Diff | ✅ 支持 | ✅ 支持 |
| 全域中英文多语言 (i18n) | ✅ 支持 | ✅ 支持 |
| 内置 MCP Bridge Server | ❌ 不包含 | ✅ 支持 |
| 8 项 AI Agent 数据库工具 | ❌ 不包含 | ✅ 支持 |
| AT Series Hub 自动同步 | ❌ 不包含 | ✅ 支持 |

---

## 🛠️ 构建与开发

### 安装依赖
```bash
npm install
```

### 本地编译与监听
```bash
npm run build        # 默认编译 MCP 变体
npm run build:base   # 编译基础纯插件版
npm run watch        # 监听模式
```

### 代码测试与类型检查
```bash
npm run typecheck    # TypeScript 严格检查
npm test             # 运行全量 60+ 测试套件 (Vitest)
```

### 打包发布 VSIX 制品
```bash
npm run package:base # 生成 at-database-0.1.1.vsix (基础版，约 1.70 MB)
npm run package:mcp  # 生成 at-database-mcp-0.1.1.vsix (MCP 版，约 1.85 MB)
```

---

## 📄 开源许可证

本项目基于 [MIT License](LICENSE) 协议开源。
