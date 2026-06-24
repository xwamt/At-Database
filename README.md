# AT Database

AT Database is a Cursor extension for browsing databases and running SQL queries with a practical daily workflow.

## Install From VSIX

1. Build the package:

```bash
npm run package:base
```

2. Install with Cursor CLI:

```bash
cursor --install-extension ./at-database-0.3.0.vsix
```

If `cursor` is not available in your shell, install from the Cursor UI extension panel by choosing "Install from VSIX".

## Development Commands

- Build extension bundle: `npm run build`
- Build base variant only: `npm run build:base`
- Type check: `npm run typecheck`
- Test: `npm test`
- Package base VSIX: `npm run package:base`

## M2 Scope (Completed)

- DBX-inspired webview UI flow adapted for AT Database
- PostgreSQL and MySQL query support in one extension
- Inline data grid edit/update/delete interactions
- Safety guardrails for risky SQL actions and safer query workflow
- Table structure panel for schema inspection during query work

## M3 Scope (Completed)

- SSH tunnel support for secure remote database access
- Redis browser for key/value inspection and workflows
- Connection pooling for efficient multi-query sessions
- 30s query timeout guardrail for long-running operations
- Schema cache for faster table and column introspection
