# Changelog

All notable changes to the AT Database extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.3] - 2026-12-08

### Added

- Support `@at-series/mcp-hub` `^0.4.0` cross-plugin target discovery (`at_list_targets`): `BridgeServer` now includes lightweight local `targets` summaries in `GET /health` for authorized MySQL, PostgreSQL, and Redis connections (zero remote network I/O, never persisted to disk, strictly filtered by `allowBackgroundAccess` / `backgroundConnectionAllowed`).
- Added `ConnectionService.getConnectedConnectionIds()` so live active/connected connection counts and `targets` states stay accurate across `GET /health`, bridge registry publish, and heartbeats.

### Changed

- Upgraded `@at-series/mcp-hub` from `0.1.x`/`^0.3.4` to `^0.4.0`, bundling IDE disconnect lifecycle hardening (0.3.4), target-aware tool routing, dead-PID registry GC, selective `fs.watch` refresh, multi-token `at_search_tools`, recursive `0700` `.at-series` directory tightening, and audit sanitization hardening into `dist/hub.js`.

## [0.1.2] - 2026-08-31

### Added

- PostgreSQL: schema-aware tree (Database → Schema → Table), CREATE TABLE DDL, views in the tree, schema-qualified dump/diff, and Save .sql from Schema Diff.
- Redis key browser restored: pattern search, load more, DB switcher, collection paging, hash HSET+HDEL, SET KEEPTTL, TTL=0 confirm, CLI confirm-not-reject for destructive commands.
- SQL workspace: statement splitting, selection-first run, multi-result tabs, destructive-SQL findings, NULL vs empty string, column resize, page jump, result CSV/JSON export.
- Streaming table export (CSV/SQL dump) and parameterized CSV import with progress, cancel, and truncation warnings.
- MCP: split read-only `db_query` from write-gated `db_execute_query` (writes require the `atDatabase.mcp.allowWrite` setting).
- MCP: new tools `db_sample_rows`, `db_explain_query`, `db_test_connection`, `db_export_table`, `db_redis_delete`, `db_redis_expire`.
- MCP: structured tool errors `{ code, message, hint }`; Redis tools accept a `database` index; `db_get_slow_queries` supports Redis (SLOWLOG + client list).
- Settings: `atDatabase.queryTimeoutMs`, `atDatabase.maxRows`, `atDatabase.mcp.autoStart`, `atDatabase.mcp.allowWrite`.
- Connections view welcome screen with an Add Connection shortcut when no connections exist.
- Connection form field validation with localized inline errors; connection tests time out after 15s and can be cancelled.
- Confirmation dialog before deleting a connection (saved credentials are removed too).

### Changed

- Command palette only lists globally runnable commands; tree-context commands are hidden.
- Slow query panel warns when a PostgreSQL cancel request does not take effect; digest notices are localized.
- README MCP tool table is generated from the tool catalog (`npm run docs:mcp`).

## [0.1.1] - 2026-08-21

### Added

- Redis workspace expansion: key browser tree/flat views, type-specific editors (list/set/zset/stream), TTL management, and key creation.
- Redis slow log view, connected clients list, and an interactive CLI console with quick commands.
- Pub/Sub live console with subscribe/psubscribe and publish support.

### Changed

- i18n polish across webviews and extension host messages.

## [0.1.0] - 2026-08-18

### Added

- Initial release: full-featured database client for PostgreSQL, MySQL, and Redis.
- Connections tree with schema browsing, table data grid, SQL query workspace, and table structure views.
- SSH tunneling with host key verification, SecretStorage-backed credentials, and SSL support.
- CSV/SQL dump export, CSV import, schema diff with migration DDL generation, and slow query diagnostics.
- MCP bridge server exposing database tools to AI agents (MCP variant).
